import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RateLimiter, visitorKey } from "@/lib/security/rate-limit";
import { checkContact, CONTACT_MESSAGE_MAX } from "@/lib/validation/contact";
import { contactEmail, readContactConfig, sendContact, verifyTurnstile } from "@/server/contact";

/** The public contact form without any network: rules, limits, Turnstile, delivery and route. */
const PASS_SECRET = "1x0000000000000000000000000000000AA";
const REAL_SECRET = "0x4AAAAAAA-unit-test-only";
const good = { email: "pat@example.com", message: "Can we connect three tenants?" };
const answer = (body: unknown, status = 200) =>
  vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status }));
const sentBody = (f: ReturnType<typeof answer>, call = 0) =>
  JSON.parse(String(f.mock.calls[call]![1]!.body)) as Record<string, unknown>;

describe("contact form rules", () => {
  it("accepts and normalizes an ordinary message", () => {
    const { values, errors } = checkContact({
      email: "  Pat.O'Neil+cl@mail.example.co.uk ",
      message: "  First line\r\nSecond\u0000 line\u202e  ",
    });
    expect(errors).toEqual({});
    expect(values).toEqual({
      email: "Pat.O'Neil+cl@mail.example.co.uk",
      message: "First line\nSecond line",
    });
  });

  it.each([
    "",
    "pat",
    "pat@example",
    "@example.com",
    "pat@exa mple.com",
    "pat@-example.com",
    "Pat <pat@example.com>",
    "a@example.com,b@example.com",
    "pat@example.com\r\nBcc: x@example.com",
    `${"a".repeat(65)}@example.com`,
    42,
  ])("refuses the address %j", (email) => {
    expect(checkContact({ ...good, email }).errors.email).toBeTruthy();
  });

  it("needs a message of a sensible length", () => {
    expect(checkContact({ ...good, message: "" }).errors.message).toBeTruthy();
    expect(checkContact({ ...good, message: "Hi" }).errors.message).toMatch(/at least/);
    const long = "a".repeat(CONTACT_MESSAGE_MAX);
    expect(checkContact({ ...good, message: long }).errors.message).toBeUndefined();
    expect(checkContact({ ...good, message: `${long}a` }).errors.message).toMatch(/at most/);
  });
});

describe("request limits", () => {
  it("counts per key and forgets after the window", () => {
    const limiter = new RateLimiter(2, 1000);
    expect([limiter.take("a", 0), limiter.take("a", 1), limiter.take("a", 2)]).toEqual([
      true,
      true,
      false,
    ]);
    expect(limiter.take("b", 2)).toBe(true);
    expect(limiter.take("a", 1500)).toBe(true);
  });

  it("does not grow without end", () => {
    const limiter = new RateLimiter(1, 1000, 2);
    for (const key of ["a", "b", "c"]) limiter.take(key, 0);
    expect(limiter.take("c", 1)).toBe(false);
    expect(limiter.take("a", 1)).toBe(true);
  });

  it("uses the address written by the proxy, not one the sender can type", () => {
    const key = (value?: string) =>
      visitorKey(new Headers(value ? { "x-forwarded-for": value } : {}));
    expect(key("1.1.1.1, 203.0.113.7")).toBe("203.0.113.7");
    expect(key("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(key("2001:db8:1:2:3:4:5:6")).toBe(key("2001:0db8:1:2::9"));
    expect(key("2001:db8::1")).toBe("2001:db8:0:0");
    expect(key()).toBe("unknown");
  });
});

describe("contact configuration", () => {
  const full = {
    NODE_ENV: "production",
    CONTACT_EMAIL_PROVIDER: "resend",
    RESEND_API_KEY: "unit-test-key",
    CONTACT_TO_EMAIL: "owner@example.com",
    CONTACT_FROM_EMAIL: "CloudLedger <contact@mail.example.com>",
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: "0x4AAAAAAA-site",
    TURNSTILE_SECRET_KEY: REAL_SECRET,
  };

  it("is off without a provider and names each missing variable", () => {
    expect(readContactConfig({ EMAIL_TRANSPORT: "console" })).toEqual({
      missing: ["CONTACT_EMAIL_PROVIDER"],
    });
    for (const name of Object.keys(full).slice(2))
      expect(readContactConfig({ ...full, [name]: "" })).toEqual({ missing: [name] });
    expect(readContactConfig(full)).toHaveProperty("config.provider", "resend");
  });

  it("refuses Cloudflare's test keys for real email in production", () => {
    const test = {
      ...full,
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
      TURNSTILE_SECRET_KEY: PASS_SECRET,
    };
    expect(readContactConfig(test)).toEqual({
      missing: ["NEXT_PUBLIC_TURNSTILE_SITE_KEY", "TURNSTILE_SECRET_KEY"],
    });
    expect(readContactConfig({ ...test, NODE_ENV: "development" })).toHaveProperty("config");
  });

  it("uses the local test inbox when the app does", () => {
    expect(
      readContactConfig({
        EMAIL_TRANSPORT: "mailpit",
        NEXT_PUBLIC_TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
      }),
    ).toMatchObject({
      config: {
        provider: "mailpit",
        to: "contact@cloudledger.localhost",
        turnstileSecret: PASS_SECRET,
      },
    });
  });
});

describe("Turnstile check on the server", () => {
  beforeEach(() => vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://cloudledger.example"));
  afterEach(() => vi.unstubAllEnvs());
  const genuine = { success: true, action: "contact", hostname: "cloudledger.example" };

  it("accepts a genuine token of this form and this site", async () => {
    const f = answer(genuine);
    expect(await verifyTurnstile("token", REAL_SECRET, f)).toBe("ok");
    expect(sentBody(f)).toEqual({ secret: REAL_SECRET, response: "token" });
  });

  it.each([
    ["a refused token", { success: false, "error-codes": ["timeout-or-duplicate"] }],
    ["a token of another form", { ...genuine, action: "login" }],
    ["a token of another site", { ...genuine, hostname: "evil.example" }],
    ["an answer without details", { success: true }],
  ])("rejects %s", async (_name, body) => {
    expect(await verifyTurnstile("token", REAL_SECRET, answer(body))).toBe("rejected");
  });

  it("asks nobody about a missing or oversized token, and never passes on an outage", async () => {
    const f = answer(genuine);
    expect(await verifyTurnstile("", REAL_SECRET, f)).toBe("rejected");
    expect(await verifyTurnstile("x".repeat(2049), REAL_SECRET, f)).toBe("rejected");
    expect(f).not.toHaveBeenCalled();
    expect(await verifyTurnstile("token", REAL_SECRET, answer({}, 500))).toBe("unavailable");
    const down = vi.fn<typeof fetch>(() => Promise.reject(new Error("offline")));
    expect(await verifyTurnstile("token", REAL_SECRET, down)).toBe("unavailable");
  });
});

describe("delivery", () => {
  const config = {
    provider: "resend" as const,
    to: "owner@example.com",
    from: "CloudLedger <contact@mail.example.com>",
    apiKey: "unit-test-key",
    mailpitUrl: "",
    turnstileSecret: REAL_SECRET,
  };

  it("sends from the verified sender and answers go to the visitor", async () => {
    const f = answer({ id: "1" });
    await sendContact(good, config, f);
    const [url, init] = f.mock.calls[0]!;
    expect(String(url)).toBe("https://api.resend.com/emails");
    expect(init!.headers).toMatchObject({ authorization: "Bearer unit-test-key" });
    expect(sentBody(f)).toEqual({
      from: config.from,
      to: [config.to],
      reply_to: good.email,
      ...contactEmail(good),
    });
    // A retry carries the same key, so the provider delivers it once.
    await sendContact(good, config, f);
    const keys = f.mock.calls.map(
      (c) => (c[1]!.headers as Record<string, string>)["idempotency-key"],
    );
    expect(keys[0]).toBe(keys[1]);
  });

  it("uses the local inbox only on this machine", async () => {
    const f = answer({});
    const local = { ...config, provider: "mailpit" as const, mailpitUrl: "http://127.0.0.1:54324" };
    await sendContact(good, local, f);
    expect(String(f.mock.calls[0]![0])).toBe("http://127.0.0.1:54324/api/v1/send");
    expect(sentBody(f)).toMatchObject({ ReplyTo: [{ Email: good.email }] });
    const remote = { ...local, mailpitUrl: "https://mail.example.com" };
    await expect(sendContact(good, remote, f)).rejects.toThrow(/local/);
  });

  it("reports only the status of a failure", async () => {
    const refused = answer({ message: "secret detail" }, 403);
    await expect(sendContact(good, config, refused)).rejects.toThrow(/^resend_status_403$/);
  });
});

describe("POST /api/contact", () => {
  const network = vi.fn<typeof fetch>();
  let POST: (request: Request) => Promise<Response>;

  beforeEach(async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
    vi.stubEnv("CONTACT_EMAIL_PROVIDER", "mailpit");
    vi.stubEnv("MAILPIT_URL", "http://127.0.0.1:54324");
    vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "1x00000000000000000000AA");
    vi.stubEnv("TURNSTILE_SECRET_KEY", PASS_SECRET);
    vi.stubGlobal("fetch", network);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    network.mockReset();
    network.mockImplementation(async () => new Response('{"success":true}'));
    ({ POST } = await import("@/app/api/contact/route"));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const request = (body: unknown, headers: Record<string, string> = {}) =>
    new Request("http://localhost:3000/api/contact", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:3000", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const valid = { ...good, captchaToken: "token" };

  it("checks the token, then delivers", async () => {
    expect((await POST(request(valid))).status).toBe(200);
    expect(network.mock.calls.map((c) => new URL(String(c[0])).hostname)).toEqual([
      "challenges.cloudflare.com",
      "127.0.0.1",
    ]);
  });

  it.each([
    ["another site", valid, { origin: "https://evil.example" }, 403],
    ["a plain HTML form", valid, { "content-type": "text/plain" }, 415],
    ["broken JSON", "{", {}, 400],
    ["an invalid address", { ...valid, email: "pat" }, {}, 400],
    ["a huge body", { ...valid, message: "a".repeat(40_000) }, {}, 400],
    ["a missing token", good, {}, 403],
  ])("refuses %s without any delivery", async (_name, body, headers, status) => {
    expect((await POST(request(body, headers))).status).toBe(status);
    expect(network).not.toHaveBeenCalled();
  });

  it("does not deliver when Cloudflare refuses the token", async () => {
    network.mockImplementation(async () => new Response('{"success":false}'));
    expect((await POST(request(valid))).status).toBe(403);
    expect(network).toHaveBeenCalledOnce();
  });

  it("limits one visitor and leaves others alone", async () => {
    const from = (ip: string) => POST(request(valid, { "x-forwarded-for": ip }));
    for (let i = 0; i < 10; i++) expect((await from("203.0.113.7")).status).toBe(200);
    expect((await from("203.0.113.7")).status).toBe(429);
    expect((await from("203.0.113.8")).status).toBe(200);
  });

  it("says so when delivery fails, and logs neither address nor message", async () => {
    network.mockImplementation(async (url) =>
      String(url).includes("siteverify")
        ? new Response('{"success":true}')
        : new Response("no", { status: 500 }),
    );
    expect((await POST(request(valid))).status).toBe(502);
    expect(vi.mocked(console.error).mock.calls).toEqual([
      ["[contact] delivery failed: mailpit_status_500"],
    ]);
  });

  it("is closed when nothing can deliver the message", async () => {
    vi.stubEnv("CONTACT_EMAIL_PROVIDER", "");
    vi.stubEnv("EMAIL_TRANSPORT", "console");
    expect((await POST(request(valid))).status).toBe(503);
    expect(network).not.toHaveBeenCalled();
  });
});
