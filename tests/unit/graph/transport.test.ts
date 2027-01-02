import { describe, expect, it, vi } from "vitest";
import {
  assertGraphRead,
  GraphApiError,
  GraphReadOnlyViolationError,
  GraphTransport,
  type GraphTransportOptions,
} from "@/lib/cloud/providers/graph/transport";
import {
  GRAPH_ORIGIN,
  isAllowedGraphPath,
  ownPermissionsRequest,
  REQUIRED_PERMISSIONS,
  SOURCE_REQUESTS,
} from "@/lib/cloud/providers/graph/requests";
import { safeGraphCode } from "@/lib/errors/safe";

/**
 * Microsoft Graph Core, plan 4.1 and 7.1 "read-only guard" and "reading": what may leave
 * CloudLedger for Microsoft Graph, and when a list counts as read.
 */

const APP = "aaaaaaaa-1111-4222-8333-444444444444";
const USERS = SOURCE_REQUESTS.user;
const first = (r = USERS) =>
  new URL(`${GRAPH_ORIGIN}${r.path}?$select=${r.select}${r.top ? `&$top=${r.top}` : ""}`);
const nextLink = (token: string, r = USERS) =>
  `${GRAPH_ORIGIN}${r.path}?$select=${encodeURIComponent(r.select)}&$top=${r.top}&$skiptoken=${token}`;

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });

function transport(
  handler: (url: URL, init: RequestInit) => Response | Promise<Response>,
  opts: GraphTransportOptions = {},
) {
  const waits: number[] = [];
  const fetchMock = vi.fn((input: URL | RequestInfo, init?: RequestInit) =>
    Promise.resolve(handler(new URL(String(input)), init ?? {})),
  );
  const t = new GraphTransport(async () => "TEST_ONLY_graph_token", {
    fetch: fetchMock as unknown as typeof fetch,
    sleep: async (ms) => void waits.push(ms),
    ...opts,
  });
  return { t, fetchMock, waits };
}

describe("only five fixed reads leave CloudLedger", () => {
  const requests = [...Object.values(SOURCE_REQUESTS), ownPermissionsRequest(APP)];

  it("allows exactly the documented requests", () => {
    for (const r of requests) {
      expect(isAllowedGraphPath(r.path), r.path).toBe(true);
      expect(() => assertGraphRead("GET", first(r), r), r.path).not.toThrow();
    }
    expect(requests.map((r) => r.path)).toEqual([
      "/v1.0/users",
      "/v1.0/groups",
      "/v1.0/applications",
      "/v1.0/servicePrincipals",
      `/v1.0/servicePrincipals(appId='${APP}')/appRoleAssignments`,
    ]);
  });

  it.each(["POST", "PUT", "PATCH", "DELETE", "HEAD", "get"])("refuses the method %s", (method) => {
    for (const r of requests)
      expect(() => assertGraphRead(method, first(r), r)).toThrow(GraphReadOnlyViolationError);
  });

  it.each([
    ["another host", "https://graph.microsoft.us/v1.0/users?$select=id"],
    ["a look-alike host", "https://graph.microsoft.com.example.com/v1.0/users"],
    ["plain http", "http://graph.microsoft.com/v1.0/users"],
    ["another port", "https://graph.microsoft.com:8443/v1.0/users"],
    ["credentials in the URL", "https://a:b@graph.microsoft.com/v1.0/users"],
    ["the beta endpoint", "https://graph.microsoft.com/beta/users"],
    ["one user", "https://graph.microsoft.com/v1.0/users/1"],
    ["mail", "https://graph.microsoft.com/v1.0/users/1/messages"],
    ["sign-ins", "https://graph.microsoft.com/v1.0/auditLogs/signIns"],
    ["group members", "https://graph.microsoft.com/v1.0/groups/1/members"],
    ["the batch endpoint", "https://graph.microsoft.com/v1.0/$batch"],
    ["another list than asked for", "https://graph.microsoft.com/v1.0/groups"],
    ["a traversal", "https://graph.microsoft.com/v1.0/groups/%2e%2e/users"],
    ["a doubly encoded path", "https://graph.microsoft.com/v1.0/users%252Fx"],
    ["a trailing slash", "https://graph.microsoft.com/v1.0/users/"],
  ])("refuses %s", (_what, url) => {
    expect(() => assertGraphRead("GET", new URL(url), USERS)).toThrow(GraphReadOnlyViolationError);
  });

  it.each([
    ["another selection", "?$select=id,passwordProfile"],
    ["no selection", "?$top=999"],
    ["$expand", `?$select=${USERS.select}&$expand=memberOf`],
    ["$filter", `?$select=${USERS.select}&$filter=x`],
    ["$search", `?$select=${USERS.select}&$search=x`],
    ["a second selection", `?$select=${USERS.select}&$select=id`],
    ["a fragment", `?$select=${USERS.select}#x`],
    ["an unknown parameter", `?$select=${USERS.select}&api-version=1`],
  ])("refuses %s", (_what, query) => {
    expect(() =>
      assertGraphRead("GET", new URL(`${GRAPH_ORIGIN}/v1.0/users${query}`), USERS),
    ).toThrow(GraphReadOnlyViolationError);
  });

  it("asks for three read permissions and never for User.Read.All (GR-02)", () => {
    expect(REQUIRED_PERMISSIONS).toEqual([
      "User.ReadBasic.All",
      "Group.ReadBasic.All",
      "Application.Read.All",
    ]);
  });

  it("requests no sensitive property", () => {
    const selected = requests.map((r) => r.select).join(",");
    expect(selected).not.toMatch(
      /passwordProfile|signInActivity|mobilePhone|jobTitle|members|owners|hint|secretText|thumbprint/i,
    );
  });

  it("accepts only an application id for the permission request", () => {
    for (const bad of ["", "x", "1' or '1", `${APP}')/owners?x=('`])
      expect(() => ownPermissionsRequest(bad)).toThrow("Invalid application id");
  });

  it("sends one GET without redirects, with the token only in the header", async () => {
    const { t, fetchMock } = transport(() => json({ value: [{ id: "1" }] }));
    await t.readAll(USERS);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(String(first()));
    expect(init).toMatchObject({ method: "GET", redirect: "error" });
    expect(init!.body).toBeUndefined();
    expect(String(url)).not.toContain("TEST_ONLY_graph_token");
  });
});

describe("reading a list to its end", () => {
  it("follows Microsoft's links and returns every row", async () => {
    const { t, fetchMock } = transport((url) =>
      url.searchParams.has("$skiptoken")
        ? json({ value: [{ id: "3" }] })
        : json({ value: [{ id: "1" }, { id: "2" }], "@odata.nextLink": nextLink("p2") }),
    );
    expect(await t.readAll(USERS)).toEqual([{ id: "1" }, { id: "2" }, { id: "3" }]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(t.requests).toBe(2);
  });

  it("an empty page in the middle does not end the list", async () => {
    const { t } = transport((url) => {
      const token = url.searchParams.get("$skiptoken");
      if (!token) return json({ value: [{ id: "1" }], "@odata.nextLink": nextLink("a") });
      if (token === "a") return json({ value: [], "@odata.nextLink": nextLink("b") });
      return json({ value: [{ id: "2" }] });
    });
    expect(await t.readAll(USERS)).toHaveLength(2);
  });

  it.each([
    ["another host", "https://evil.example.com/v1.0/users?$skiptoken=x"],
    ["another list", `${GRAPH_ORIGIN}/v1.0/groups?$skiptoken=x`],
    ["one object", `${GRAPH_ORIGIN}/v1.0/users/1?$skiptoken=x`],
    ["a wider selection", `${GRAPH_ORIGIN}/v1.0/users?$select=id,mobilePhone&$skiptoken=x`],
    ["no URL", "not a url"],
  ])("never follows a link to %s, and the list is incomplete", async (_what, link) => {
    const { t, fetchMock } = transport(() =>
      json({ value: [{ id: "1" }], "@odata.nextLink": link }),
    );
    await expect(t.readAll(USERS)).rejects.toThrow(/user list from Microsoft Graph is incomplete/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a repeated link or the page limit makes the list incomplete", async () => {
    const same = transport(() => json({ value: [], "@odata.nextLink": nextLink("same") }));
    await expect(same.t.readAll(USERS)).rejects.toMatchObject({ reason: "repeated_token" });
    let n = 0;
    const endless = transport(() => json({ value: [], "@odata.nextLink": nextLink(`p${++n}`) }), {
      maxPages: 3,
    });
    await expect(endless.t.readAll(USERS)).rejects.toMatchObject({ reason: "page_limit" });
    expect(endless.fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["no value", {}],
    ["a value that is no list", { value: { id: "1" } }],
    ["a link that is no text", { value: [], "@odata.nextLink": 5 }],
    ["null", null],
  ])("a response with %s is incomplete, not empty", async (_what, body) => {
    const { t } = transport(() => json(body));
    await expect(t.readAll(USERS)).rejects.toMatchObject({ reason: "malformed" });
  });

  it("a failure on a later page fails the whole list", async () => {
    const { t } = transport((url) =>
      url.searchParams.has("$skiptoken")
        ? json({ error: { code: "Authorization_RequestDenied" } }, { status: 403 })
        : json({ value: [{ id: "1" }], "@odata.nextLink": nextLink("p2") }),
    );
    await expect(t.readAll(USERS)).rejects.toBeInstanceOf(GraphApiError);
  });

  it("a probe asks for one row", async () => {
    const { t, fetchMock } = transport(() => json({ value: [{ id: "1" }] }));
    await t.probe(USERS);
    expect(String(fetchMock.mock.calls[0]![0])).toContain("$top=1");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("throttling and failures", () => {
  it("waits at least Retry-After before the next attempt", async () => {
    let n = 0;
    const { t, waits } = transport(() =>
      n++ === 0 ? json({}, { status: 429, headers: { "retry-after": "7" } }) : json({ value: [] }),
    );
    await t.readAll(USERS);
    expect(waits).toHaveLength(1);
    expect(waits[0]).toBeGreaterThanOrEqual(7000);
    expect(waits[0]).toBeLessThan(7300);
  });

  it("backs off exponentially when Microsoft names no delay", async () => {
    const { t, waits } = transport(() => json({}, { status: 503 }), { maxRetries: 3 });
    await expect(t.readAll(USERS)).rejects.toMatchObject({ status: 503, transient: true });
    expect(waits.map((w) => Math.floor(w / 1000))).toEqual([1, 2, 4]);
  });

  it("postpones a read when Microsoft asks for a long wait, instead of ignoring it", async () => {
    const { t, waits } = transport(() =>
      json({}, { status: 429, headers: { "retry-after": "3600" } }),
    );
    await expect(t.readAll(USERS)).rejects.toMatchObject({
      throttled: true,
      retryAfterMs: 3_600_000,
    });
    expect(waits).toEqual([]);
  });

  describe("a connection that breaks while the answer arrives (C-10)", () => {
    /** Status 200 and the start of a page, then `error` instead of the rest. */
    const broken = (error: Error) => () => {
      let sent = false;
      return new Response(
        new ReadableStream({
          pull(c) {
            if (sent) return c.error(error);
            sent = true;
            c.enqueue(new TextEncoder().encode('{"value":[{"id":"1"'));
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    it("is repeated like any network failure, and the list is then complete", async () => {
      const answers = [
        () => json({ value: [{ id: "1" }], "@odata.nextLink": nextLink("two") }),
        broken(new TypeError("terminated")),
        () => json({ value: [{ id: "2" }] }),
      ];
      const { t, waits } = transport(() => answers.shift()!());
      await expect(t.readAll(USERS)).resolves.toEqual([{ id: "1" }, { id: "2" }]);
      expect(waits).toHaveLength(1);
      expect(t.requests).toBe(3);
    });

    it.each([
      [new TypeError("terminated"), "NetworkError", /could not be reached/],
      [new DOMException("late", "TimeoutError"), "Timeout", /did not respond in time/],
    ])("that stays broken is a temporary error, not a wrong shape", async (error, code, text) => {
      const { t, fetchMock } = transport(broken(error as Error), { maxRetries: 2 });
      const failure = await t.readAll(USERS).catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(GraphApiError);
      expect(failure).toMatchObject({ status: 0, code, transient: true });
      expect((failure as Error).message).toMatch(text);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it("a complete answer that is not JSON is still a wrong shape and not repeated", async () => {
      const { t, fetchMock } = transport(() => new Response("<html>", { status: 200 }));
      await expect(t.readAll(USERS)).rejects.toThrow(/documented shape/);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  it("a refusal is a missing permission, not a retry and not an empty list", async () => {
    const { t, fetchMock } = transport(() =>
      json({ error: { code: "Authorization_RequestDenied", message: "x" } }, { status: 403 }),
    );
    await expect(t.readAll(USERS)).rejects.toMatchObject({
      capabilityStatus: "missing_permission",
      transient: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("errors never carry the token, the URL or Microsoft's text (F-240)", async () => {
    const canary = "TEST_ONLY_CANARY person@example.com";
    const { t } = transport(() =>
      json({ error: { code: canary, message: canary } }, { status: 400 }),
    );
    const e = (await t.readAll(USERS).catch((x: unknown) => x)) as GraphApiError;
    const text = `${e.message} ${e.code} ${JSON.stringify(e)} ${String(e.cause)}`;
    expect(text).not.toMatch(/CANARY|example\.com|TEST_ONLY_graph_token|https:/);
    expect(safeGraphCode(canary)).toBe("Other");
    const offline = transport(() => Promise.reject(new Error(canary)), { maxRetries: 0 });
    const n = (await offline.t.readAll(USERS).catch((x: unknown) => x)) as GraphApiError;
    expect(`${n.message} ${JSON.stringify(n)} ${String(n.cause)}`).not.toContain("CANARY");
    expect(n).toMatchObject({ status: 0, transient: true });
  });
});
