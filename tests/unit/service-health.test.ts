import { describe, expect, it } from "vitest";
import { toHealthEvent } from "@/lib/data/mappers";
import {
  eventClosed,
  serviceEventState,
  impactWindowEnd,
  overlapsPeriod,
  serviceWindowLabel,
} from "@/lib/domain/health-event";
import { RG_QUERIES } from "@/lib/cloud/providers/azure/client";
import { parseServiceHealthRow, serviceHealthOpen } from "@/lib/cloud/providers/azure/signals";

/** F-14: Azure Service Health events, read through Resource Graph. */

const SUB = "00000000-0000-0000-0000-0000000000aa";
const row = (p: Record<string, unknown> = {}) => ({
  id: `/subscriptions/${SUB}/providers/Microsoft.ResourceHealth/events/AB12-CD3`,
  name: "AB12-CD3",
  subscriptionId: SUB,
  eventType: "ServiceIssue",
  status: "Active",
  title: "Azure SQL Database – West Europe – connectivity issues",
  summary: "<p>Starting at <strong>09:00 UTC</strong> customers may see errors.</p>",
  impact: [
    {
      ImpactedService: "SQL Database",
      ImpactedRegions: [{ ImpactedRegion: "West Europe" }, { ImpactedRegion: "North Europe" }],
    },
  ],
  impactStart: "2026-12-07T09:00:00Z",
  impactMitigation: null,
  lastUpdate: "2026-12-07T09:30:00Z",
  ...p,
});

describe("Service Health query (F-14)", () => {
  it("reads Microsoft.ResourceHealth/events from ServiceHealthResources", () => {
    expect(RG_QUERIES.serviceHealth).toMatch(/^servicehealthresources/);
    expect(RG_QUERIES.serviceHealth).toMatch(/type =~ 'microsoft\.resourcehealth\/events'/);
    for (const t of ["ServiceIssue", "PlannedMaintenance", "HealthAdvisory", "SecurityAdvisory"])
      expect(RG_QUERIES.serviceHealth).toContain(`'${t}'`);
  });
});

describe("parseServiceHealthRow", () => {
  it("keeps a closed incident with an impossible mitigation in its start period", () => {
    const end = "0001-01-01T00:00:00Z";
    const sig = parseServiceHealthRow(row({ status: "Resolved", impactMitigation: end }))!;
    expect(sig.mitigatedAt).toBeNull();
    expect(serviceHealthOpen(sig, new Date("2026-12-18"))).toBe(false);
    const event = toHealthEvent({
      source: "service_health",
      started_at: sig.startedAt!,
      resolved_at: end,
      health_state: "available",
      title: "A &amp; B &#38; &lt;b&gt; &amp;lt;",
      summary: "First&nbsp;&#160;second &amp; &lt;b&gt; &amp;lt;",
    } as Parameters<typeof toHealthEvent>[0]);
    expect(event.title).toBe("A & B & <b> &lt;");
    expect(event.summary).toBe("First second & <b> &lt;");
    expect(event.resolvedAt).toBeNull();
    expect(eventClosed(event)).toBe(true);
    expect(serviceWindowLabel(event)).toBe("Ended");
    expect(overlapsPeriod(event, "2026-12-01", "2026-12-18")).toBe(true);
    expect(overlapsPeriod(event, "2026-12-08", "2026-12-18")).toBe(false);
    // O-1: Microsoft's status and the end of the impact window are two facts.
    const label = (x: Partial<typeof event>) => serviceEventState({ ...event, ...x });
    const past = "2026-12-08T01:00:00Z";
    expect(label({ providerStatus: "Active", resolvedAt: past })).toBe(
      "Active (Microsoft), impact window ended",
    );
    expect(label({ providerStatus: "Active" })).toBe(
      "No longer returned by Microsoft, last status Active",
    );
    expect(label({ providerStatus: "Resolved", resolvedAt: past })).toBe("Resolved (Microsoft)");
    expect(label({ providerStatus: "Active", healthState: "unknown" })).toBe("Active (Microsoft)");
    expect(label({ providerStatus: null })).toBe("Ended");
    const active = { ...event, healthState: "unknown" as const };
    expect(serviceWindowLabel(active)).toBe("In effect");
    expect(overlapsPeriod(active, "2026-12-08", "2026-12-18")).toBe(true);
    expect(
      overlapsPeriod({ ...event, resolvedAt: "2026-12-08T01:00:00Z" }, "2026-12-08", "2026-12-18"),
    ).toBe(true);
  });
  it("maps an active service issue with impacted services and regions", () => {
    const s = parseServiceHealthRow(row())!;
    expect(s).toMatchObject({
      trackingId: "AB12-CD3",
      subscriptionId: SUB,
      eventType: "ServiceIssue",
      status: "Active",
      services: ["SQL Database"],
      regions: ["North Europe", "West Europe"],
      startedAt: "2026-12-07T09:00:00.000Z",
      mitigatedAt: null,
    });
    expect(s.summary).toBe("Starting at 09:00 UTC customers may see errors.");
    expect(serviceHealthOpen(s, new Date("2026-12-07T10:00:00Z"))).toBe(true);
  });

  it("accepts camel-case impact fields and leaves unreadable times unknown", () => {
    const s = parseServiceHealthRow(
      row({
        impact: [
          { impactedService: "App Service", impactedRegions: [{ impactedRegion: "East US" }] },
        ],
        impactStart: "not a date",
      }),
    )!;
    expect(s.services).toEqual(["App Service"]);
    expect(s.regions).toEqual(["East US"]);
    expect(s.startedAt).toBeNull();
  });

  it("rejects rows that are not recognizable events", () => {
    expect(parseServiceHealthRow(row({ eventType: "EmergingIssues" }))).toBeNull();
    expect(parseServiceHealthRow(row({ eventType: "Billing" }))).toBeNull();
    expect(parseServiceHealthRow(row({ id: null }))).toBeNull();
    expect(parseServiceHealthRow(row({ subscriptionId: undefined }))).toBeNull();
  });

  it("decides whether maintenance and advisories are still in effect", () => {
    const now = new Date("2026-12-07T10:00:00Z");
    const m = (p: Record<string, unknown>) =>
      serviceHealthOpen(
        parseServiceHealthRow(row({ eventType: "PlannedMaintenance", ...p }))!,
        now,
      );
    expect(m({ status: "Active", impactMitigation: "2026-12-08T00:00:00Z" })).toBe(true);
    expect(m({ status: "Active", impactMitigation: "2026-12-07T09:30:00Z" })).toBe(false);
    expect(m({ status: "Active", impactMitigation: "2026-12-06T00:00:00Z" })).toBe(true);
    expect(m({ status: "Resolved", impactMitigation: "2026-12-08T00:00:00Z" })).toBe(false);
    expect(m({ status: null, impactMitigation: null })).toBe(true);
    expect(serviceHealthOpen(parseServiceHealthRow(row({ status: "Resolved" }))!, now)).toBe(false);
  });
});

describe("event status and impact window (D-2)", () => {
  const show = (iso: string) => iso.slice(0, 10);
  it("keeps Microsoft's status as returned, including values CloudLedger does not know", () => {
    expect(parseServiceHealthRow(row({ status: "Active" }))!.status).toBe("Active");
    expect(parseServiceHealthRow(row({ status: "Resolved" }))!.status).toBe("Resolved");
    expect(parseServiceHealthRow(row({ status: "InProgress" }))!.status).toBe("InProgress");
    expect(parseServiceHealthRow(row({ status: "" }))!.status).toBeNull();
    expect(parseServiceHealthRow(row({ status: undefined }))!.status).toBeNull();
  });
  it("an end date never changes the status Microsoft returned", () => {
    for (const impactMitigation of ["2026-12-07T09:30:00Z", "2028-02-03T07:18:01Z"])
      expect(
        parseServiceHealthRow(row({ eventType: "HealthAdvisory", impactMitigation }))!.status,
      ).toBe("Active");
  });
  it.each(["HealthAdvisory", "SecurityAdvisory", "ServiceIssue"])(
    "%s: past and future end dates are dates, not mitigation",
    (eventType) => {
      for (const impactEndAt of ["2026-11-19T01:22:38Z", "2028-02-03T07:18:01Z"]) {
        const text = impactWindowEnd({ eventType, impactEndAt }, show)!;
        expect(text).toBe(`impact window end date (Microsoft) ${impactEndAt.slice(0, 10)}`);
        expect(text).not.toMatch(/mitigated|resolved/i);
      }
    },
  );
  it("maintenance has a window end; no date gives no text", () => {
    expect(
      impactWindowEnd(
        { eventType: "PlannedMaintenance", impactEndAt: "2026-12-21T21:20:38Z" },
        show,
      ),
    ).toBe("window ends 2026-12-21");
    expect(impactWindowEnd({ eventType: "HealthAdvisory", impactEndAt: null }, show)).toBeNull();
  });
});
