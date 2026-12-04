import { beforeEach, describe, expect, it } from "vitest";
import { DemoRepository, emptyOverlay, memoryOverlayStore } from "@/lib/data/demo-repository";
import { DemoActionUnavailableError } from "@/lib/data/repository";
import { generateDemoDataset, type DemoDataset } from "@/lib/demo";

const ANCHOR = new Date("2026-12-04T10:00:00Z");
let data: DemoDataset;

function repo(store = memoryOverlayStore()) {
  return { repo: new DemoRepository(data, store), store };
}

beforeEach(() => {
  data = generateDemoDataset(ANCHOR);
});

describe("DemoRepository reads", () => {
  it("excludes deleted resources unless asked and pages results", async () => {
    const { repo: r } = repo();
    const active = await r.listResources({ pageSize: 500 });
    const all = await r.listResources({ includeDeleted: true, pageSize: 500 });
    expect(active.total).toBe(data.resources.filter((x) => !x.deletedAt).length);
    expect(all.total).toBe(data.resources.length);
    const p1 = await r.listResources({ page: 1, pageSize: 10 });
    const p2 = await r.listResources({ page: 2, pageSize: 10 });
    expect(p1.rows).toHaveLength(10);
    expect(p1.rows.map((x) => x.id)).not.toEqual(p2.rows.map((x) => x.id));
  });

  it("scopes every list by client", async () => {
    const { repo: r } = repo();
    const client = data.clients[0]!;
    const res = await r.listResources({ clientId: client.id, pageSize: 500 });
    expect(res.rows.length).toBeGreaterThan(0);
    expect(res.rows.every((x) => x.clientId === client.id)).toBe(true);
    const findings = await r.listFindings({ clientId: client.id });
    expect(findings.every((f) => f.clientId === client.id)).toBe(true);
    const recs = await r.listRecommendations({ clientId: client.id });
    expect(recs.every((x) => x.clientId === client.id)).toBe(true);
  });

  it("searches name, group, type, region and SKU case-insensitively", async () => {
    const { repo: r } = repo();
    const res = await r.listResources({ search: "SQLDB-ORDERS" });
    expect(res.rows.map((x) => x.name)).toContain("sqldb-orders");
  });

  it("filters the unassigned project bucket", async () => {
    const { repo: r } = repo();
    const res = await r.listResources({ projectIds: ["unassigned"], pageSize: 500 });
    expect(res.total).toBeGreaterThan(0);
    expect(res.rows.every((x) => x.projectId === null)).toBe(true);
  });

  it("never sums currencies in cost summaries", async () => {
    const { repo: r } = repo();
    const rows = await r.costSummary({ from: "2026-11-01", to: "2026-11-30", groupBy: "client" });
    const currencies = new Set(rows.map((x) => x.currency));
    expect(currencies).toEqual(new Set(["EUR", "USD"]));
    for (const row of rows) {
      const client = data.clients.find((c) => c.id === row.key)!;
      expect(row.label).toBe(client.name);
    }
  });
});

describe("DemoRepository overlay mutations", () => {
  it("records finding status changes with history and audit, and persists them", async () => {
    const { repo: r, store } = repo();
    const open = (await r.listFindings({ statuses: ["open"] }))[0]!;
    await r.updateFinding(open.id, { status: "acknowledged", note: "Looking into it" });
    const after = (await r.listFindings({ resourceId: open.resourceId })).find(
      (f) => f.id === open.id,
    )!;
    expect(after.status).toBe("acknowledged");
    const history = await r.getFindingHistory(open.id);
    expect(history.at(-1)).toMatchObject({
      eventType: "status_changed",
      fromStatus: "open",
      toStatus: "acknowledged",
      note: "Looking into it",
    });
    const audit = await r.listAuditLogs({ action: "finding.status_changed" });
    expect(audit.rows[0]?.targetId).toBe(open.id);
    expect(audit.rows[0]?.metadata).toMatchObject({ demo: true });

    // A new repository instance on the same store sees the overlay (localStorage semantics).
    const reopened = new DemoRepository(data, store);
    const again = (await reopened.listFindings({})).find((f) => f.id === open.id)!;
    expect(again.status).toBe("acknowledged");
  });

  it("marks reopening a resolved finding as reopened", async () => {
    const { repo: r } = repo();
    const open = (await r.listFindings({ statuses: ["open"] }))[0]!;
    await r.updateFinding(open.id, { status: "resolved" });
    await r.updateFinding(open.id, { status: "open" });
    const history = await r.getFindingHistory(open.id);
    expect(history.at(-1)?.eventType).toBe("reopened");
    const f = (await r.listFindings({})).find((x) => x.id === open.id)!;
    expect(f.resolvedAt).toBeNull();
  });

  it("never mutates the generated dataset", async () => {
    const snapshot = JSON.stringify(data);
    const { repo: r } = repo();
    const f = data.findings.find((x) => x.status === "open")!;
    await r.updateFinding(f.id, { status: "in_progress" });
    await r.markNotificationsRead("all");
    await r.deleteBudget(data.budgets[0]!.id);
    expect(JSON.stringify(data)).toBe(snapshot);
  });

  it("creates, updates and deletes budgets in the overlay", async () => {
    const { repo: r } = repo();
    const base = data.budgets[0]!;
    const created = await r.saveBudget({ ...base, id: undefined, name: "New budget" });
    expect((await r.listBudgets()).some((b) => b.id === created.id)).toBe(true);
    await r.saveBudget({ ...created, amount: 1234 });
    expect((await r.listBudgets()).find((b) => b.id === created.id)?.amount).toBe(1234);
    await r.deleteBudget(base.id);
    expect((await r.listBudgets()).some((b) => b.id === base.id)).toBe(false);
    const actions = (await r.listAuditLogs({ pageSize: 10 })).rows.map((a) => a.action);
    expect(actions.slice(0, 3)).toEqual(["budget.deleted", "budget.updated", "budget.created"]);
  });

  it("applies manual classification and rejects cross-client projects", async () => {
    const { repo: r } = repo();
    const resource = data.resources.find((x) => !x.deletedAt && x.projectId === null)!;
    const own = data.projects.find((p) => p.clientId === resource.clientId)!;
    const foreign = data.projects.find((p) => p.clientId !== resource.clientId)!;
    await expect(
      r.setResourceClassification(resource.id, { projectId: foreign.id }),
    ).rejects.toThrow(/different client/);
    await r.setResourceClassification(resource.id, { projectId: own.id });
    const after = await r.getResource(resource.id);
    expect(after).toMatchObject({ projectId: own.id, projectSource: "manual" });
  });

  it("marks notifications read", async () => {
    const { repo: r } = repo();
    const unread = await r.listNotifications({ unreadOnly: true });
    expect(unread.length).toBeGreaterThan(0);
    await r.markNotificationsRead([unread[0]!.id]);
    expect(await r.listNotifications({ unreadOnly: true })).toHaveLength(unread.length - 1);
    await r.markNotificationsRead("all");
    expect(await r.listNotifications({ unreadOnly: true })).toHaveLength(0);
  });

  it("starts clean from an empty overlay (Reset demo)", async () => {
    const store = memoryOverlayStore();
    const r1 = new DemoRepository(data, store);
    await r1.markNotificationsRead("all");
    store.save(emptyOverlay());
    const r2 = new DemoRepository(data, store);
    expect((await r2.listNotifications({ unreadOnly: true })).length).toBeGreaterThan(0);
  });
});

describe("DemoRepository refuses privileged actions", () => {
  it.each([
    ["requestSync", (r: DemoRepository) => r.requestSync()],
    ["setSubscriptionSelected", (r: DemoRepository) => r.setSubscriptionSelected()],
    ["saveClient", (r: DemoRepository) => r.saveClient()],
    ["archiveClient", (r: DemoRepository) => r.archiveClient()],
    ["saveProject", (r: DemoRepository) => r.saveProject()],
    ["savePolicy", (r: DemoRepository) => r.savePolicy()],
    ["saveClassificationRule", (r: DemoRepository) => r.saveClassificationRule()],
    ["deleteClassificationRule", (r: DemoRepository) => r.deleteClassificationRule()],
    ["applyClassification", (r: DemoRepository) => r.applyClassification()],
  ])("%s throws DemoActionUnavailableError", async (_name, call) => {
    const { repo: r } = repo();
    await expect(call(r)).rejects.toBeInstanceOf(DemoActionUnavailableError);
  });
});
