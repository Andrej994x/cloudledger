import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { MailpitTransport, assertMailpitLocalOnly, localMailpitUrl, parseSender, redactEmail } =
  await import("@/lib/email");

const message = {
  to: "pat@example.test",
  subject: "Join Acme on CloudLedger",
  text: "text",
  html: "<p>html</p>",
};

describe("Mailpit transport (local development)", () => {
  it("posts the rendered email to Mailpit's send API", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }));
    const t = new MailpitTransport(
      "http://127.0.0.1:54324",
      "CloudLedger <no-reply@cloudledger.localhost>",
      fetchImpl as unknown as typeof fetch,
    );
    vi.spyOn(console, "info").mockImplementation(() => {});
    await t.send(message);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe("http://127.0.0.1:54324/api/v1/send");
    expect(JSON.parse(String(init.body))).toEqual({
      From: { Email: "no-reply@cloudledger.localhost", Name: "CloudLedger" },
      To: [{ Email: "pat@example.test" }],
      Subject: message.subject,
      Text: "text",
      HTML: "<p>html</p>",
    });
    // A redirect could carry the message off this machine (CX-C1-SW-02).
    expect(init.redirect).toBe("error");
  });

  it("fails on an error status without echoing the response", async () => {
    const fetchImpl = vi.fn(async () => new Response("secret body", { status: 500 }));
    const t = new MailpitTransport("http://localhost:54324", "x@y.test", fetchImpl as never);
    await expect(t.send(message)).rejects.toThrow(/^mailpit_status_500$/);
  });

  it.each([
    "https://mailpit.example.com",
    "http://10.0.0.5:54324",
    "http://127.0.0.1.example.com",
    "file:///tmp/x",
  ])("refuses a non-local Mailpit URL (%s)", (url) => {
    expect(() => localMailpitUrl(url)).toThrow(/local/);
    expect(() => new MailpitTransport(url, "x@y.test")).toThrow();
  });

  it("accepts loopback URLs", () => {
    for (const url of ["http://127.0.0.1:54324", "http://localhost:55324", "http://[::1]:54324"])
      expect(localMailpitUrl(url).protocol).toBe("http:");
  });

  it("parses sender addresses", () => {
    expect(parseSender("CloudLedger <no-reply@cloudledger.localhost>")).toEqual({
      name: "CloudLedger",
      email: "no-reply@cloudledger.localhost",
    });
    expect(parseSender('"Cloud Ledger" <a@b.test>')).toEqual({
      name: "Cloud Ledger",
      email: "a@b.test",
    });
    expect(parseSender("a@b.test")).toEqual({ name: "", email: "a@b.test" });
    expect(redactEmail("pat@example.test")).toBe("p***@example.test");
  });
});

describe("Mailpit relay check for the scoped worker (CX-C1-SW-02)", () => {
  const settings = (body: unknown, status = 200) =>
    vi.fn(async () => new Response(JSON.stringify(body), { status }));

  it("passes only when Mailpit reports its relay as off, without following redirects", async () => {
    const fetchImpl = settings({ MessageRelay: { Enabled: false } });
    await assertMailpitLocalOnly("http://127.0.0.1:54324", fetchImpl as never);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe("http://127.0.0.1:54324/api/v1/webui");
    expect(init.redirect).toBe("error");
  });

  it.each([
    ["relay on", settings({ MessageRelay: { Enabled: true } }), /relay is enabled or unknown/],
    ["setting missing", settings({}), /relay is enabled or unknown/],
    [
      "setting not a boolean",
      settings({ MessageRelay: { Enabled: "false" } }),
      /enabled or unknown/,
    ],
    ["null body", settings(null), /enabled or unknown/],
    ["error status", settings({ MessageRelay: { Enabled: false } }, 500), /answered 500/],
    ["not JSON", vi.fn(async () => new Response("<html>", { status: 200 })), /could not be read/],
    [
      "redirect or network failure",
      vi.fn(async () => {
        throw new TypeError("fetch failed: redirect mode is set to error");
      }),
      /could not be reached/,
    ],
  ])("refuses when %s", async (_case, fetchImpl, message) => {
    await expect(
      assertMailpitLocalOnly("http://127.0.0.1:54324", fetchImpl as never),
    ).rejects.toThrow(message);
  });

  it("refuses a non-local Mailpit without contacting it", async () => {
    const fetchImpl = vi.fn();
    await expect(
      assertMailpitLocalOnly("http://mail.example.com:8025", fetchImpl as never),
    ).rejects.toThrow(/local/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
