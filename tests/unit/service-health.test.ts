import { describe, expect, it } from "vitest";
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
    expect(m({ status: "Active", impactMitigation: "2026-12-06T00:00:00Z" })).toBe(false);
    expect(m({ status: "Resolved", impactMitigation: "2026-12-08T00:00:00Z" })).toBe(false);
    expect(m({ status: null, impactMitigation: null })).toBe(true);
    expect(serviceHealthOpen(parseServiceHealthRow(row({ status: "Resolved" }))!, now)).toBe(false);
  });
});
