import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * R5 (A07-001): the database refuses an invitation over the limit by storing no row (so the
 * refusal's security event is kept); the route answers 429 and sends no email.
 */
const insertResult = vi.fn<() => Promise<{ data: unknown; error: unknown }>>();
const send = vi.fn(async () => undefined);

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) =>
      table === "organization_invitations"
        ? { insert: () => ({ select: insertResult }) }
        : {
            select: () => ({
              eq: () => ({ single: async () => ({ data: { name: "Org" }, error: null }) }),
            }),
          },
  }),
  getAuthenticatedUser: async () => ({ id: "00000000-0000-4000-8000-0000000000a1" }),
}));
vi.mock("@/lib/email", () => ({ emailTransport: () => ({ send }) }));
vi.mock("@/lib/env/public", () => ({ appUrl: () => "http://localhost:3000" }));

const { POST } = await import("@/app/api/invitations/route");

const request = () =>
  new Request("http://localhost:3000/api/invitations", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:3000" },
    body: JSON.stringify({
      organizationId: "00000000-0000-4000-8000-0000000000c1",
      email: "new@example.test",
      role: "viewer",
      clientAccess: "all",
      clientIds: [],
    }),
  });

beforeEach(() => vi.clearAllMocks());

describe("POST /api/invitations", () => {
  it("answers 429 and sends nothing when the database stored no row (limit reached)", async () => {
    insertResult.mockResolvedValue({ data: [], error: null });
    const res = await POST(request());
    expect(res.status).toBe(429);
    expect(send).not.toHaveBeenCalled();
  });

  it("sends the invitation when the row was stored", async () => {
    insertResult.mockResolvedValue({ data: [{ id: "i1" }], error: null });
    const res = await POST(request());
    expect(res.status).toBe(201);
    expect(send).toHaveBeenCalledOnce();
  });

  it("keeps answering 403 for an RLS refusal", async () => {
    insertResult.mockResolvedValue({ data: null, error: { code: "42501", message: "rls" } });
    expect((await POST(request())).status).toBe(403);
    expect(send).not.toHaveBeenCalled();
  });
});
