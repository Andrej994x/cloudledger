import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import "./support/env";
import { enterAuthenticatorCode, signIn } from "./support/sign-in";
import {
  createConnectionWithCapabilities,
  createOrganizationClient,
  createSubscriptionWithResource,
  createUserWithOrganization,
} from "./support/users";

/**
 * CBD-31 §6: the write paths of the core modules, through the real forms, on a disposable stack
 * with synthetic, labelled rows. Each change is checked after a reload, so it is persisted, not
 * only held in the page. No provider is called.
 */

function admin() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/** Passes a step-up check when the page asks for one. */
async function stepUpIfAsked(page: Page, secret: string | null) {
  const code = page.getByLabel("Authentication code");
  if (secret && (await code.isVisible().catch(() => false)))
    await enterAuthenticatorCode(page, secret, "Verify");
}

async function choose(page: Page, trigger: string, option: string) {
  await page.locator(`#${trigger}`).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

test.describe("write paths persist (CBD-31 §6)", () => {
  test.describe.configure({ mode: "serial" });
  test.setTimeout(180_000);

  test("clients, projects and classification rules", async ({ page }) => {
    const owner = await createUserWithOrganization("write-estate");
    await signIn(page, owner);

    await page.goto("/app/clients");
    await page
      .getByRole("button", { name: /New client|Add client/ })
      .first()
      .click();
    await page.locator("#c-name").fill("Synthetic Write Client");
    await page.locator("#c-industry").fill("Test");
    await page.getByRole("button", { name: "Create client" }).click();
    await page.reload();
    await expect(page.getByText("Synthetic Write Client").first()).toBeVisible();

    await page.goto("/app/projects");
    await page.getByRole("button", { name: "New project" }).click();
    await choose(page, "p-client", "Synthetic Write Client");
    await page.locator("#p-name").fill("Synthetic Write Project");
    await page.getByRole("button", { name: "Create project" }).click();
    await page.reload();
    await expect(page.getByText("Synthetic Write Project").first()).toBeVisible();

    await page.getByRole("button", { name: "New rule" }).click();
    await page.locator("#r-name").fill("Synthetic web group");
    await choose(page, "r-matchType", "Resource group");
    await page.locator("#r-matchValue").fill("rg-synthetic");
    await choose(page, "r-environmentId", "Production");
    // The header shows all clients, so what the rule covers is asked and never assumed.
    await page.getByRole("button", { name: "Create rule" }).click();
    await expect(page.locator("#r-clientId-error")).toBeVisible();
    await choose(page, "r-clientId", "Whole organization (all clients)");
    await page.getByRole("button", { name: "Create rule" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.reload();
    await expect(page.getByText("Synthetic web group")).toBeVisible();

    // With a client in the header the new rule is for that client.
    await page
      .getByRole("combobox", { name: "Select client scope" })
      .filter({ visible: true })
      .click();
    await page.getByRole("option", { name: /Synthetic Write Client/ }).click();
    await page.getByRole("button", { name: "New rule" }).click();
    await expect(page.locator("#r-clientId")).toHaveText("Synthetic Write Client");
    await page.locator("#r-name").fill("Synthetic client group");
    await choose(page, "r-matchType", "Resource group");
    await page.locator("#r-matchValue").fill("rg-client");
    await choose(page, "r-environmentId", "Production");
    await page.getByRole("button", { name: "Create rule" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    const { data: client } = await admin()
      .from("clients")
      .select("id")
      .eq("organization_id", owner.organizationId)
      .eq("name", "Synthetic Write Client")
      .single();
    const { data: rules } = await admin()
      .from("classification_rules")
      .select("name, match_type, match_value, client_id")
      .eq("organization_id", owner.organizationId)
      .order("created_at");
    expect(rules).toEqual([
      {
        name: "Synthetic web group",
        match_type: "resource_group",
        match_value: "rg-synthetic",
        client_id: null,
      },
      {
        name: "Synthetic client group",
        match_type: "resource_group",
        match_value: "rg-client",
        client_id: client!.id,
      },
    ]);
  });

  test("budgets, governance policy, notification preferences and data settings", async ({
    page,
  }) => {
    const owner = await createUserWithOrganization("write-settings");
    await signIn(page, owner);

    await page.goto("/app/budgets");
    await page
      .getByRole("button", { name: /New budget|Create budget/ })
      .first()
      .click();
    await page.locator("#b-name").fill("Synthetic monthly budget");
    await choose(page, "b-scope", "Whole organization");
    await page.locator("#b-amount").fill("1234");
    await page.getByRole("button", { name: "Create budget" }).click();
    await page.reload();
    await expect(page.getByText("Synthetic monthly budget").first()).toBeVisible();

    await page.goto("/app/governance");
    await page.getByRole("button", { name: "Edit organization default" }).click();
    await page.locator("#g-tags").fill("owner, cost-center");
    await page.getByRole("button", { name: "Save policy" }).click();
    await page.reload();
    const { data: policy } = await admin()
      .from("governance_policies")
      .select("required_tags")
      .eq("organization_id", owner.organizationId)
      .is("client_id", null)
      .single();
    expect(policy?.required_tags).toEqual(["owner", "cost-center"]);

    await page.goto("/app/notifications");
    // F-04: only the produced categories are offered.
    await expect(page.getByRole("switch", { name: /^Cost anomalies/ })).toHaveCount(0);
    await expect(
      page.getByRole("switch", { name: "Connection credentials expiring in app" }),
    ).toHaveCount(1);
    await expect(page.getByRole("switch", { name: "New Azure subscriptions in app" })).toHaveCount(
      1,
    );
    await expect(page.getByRole("switch", { name: "New recommendations in app" })).toHaveCount(0);
    const email = page.getByRole("switch", { name: "Budget thresholds by email" });
    await email.click();
    await expect(email).toBeChecked();
    await page.reload();
    await expect(page.getByRole("switch", { name: "Budget thresholds by email" })).toBeChecked();

    await page.goto("/app/settings");
    await page.getByRole("tab", { name: "Sync & retention" }).click();
    await page.locator("#d-staleAfterHours").fill("72");
    await page.getByRole("button", { name: "Save changes" }).click();
    await stepUpIfAsked(page, owner.totpSecret);
    await expect
      .poll(async () => {
        const { data } = await admin()
          .from("organizations")
          .select("settings")
          .eq("id", owner.organizationId)
          .single();
        return (data?.settings as { stale_after_hours?: number } | null)?.stale_after_hours;
      })
      .toBe(72);
  });

  test("deferred notification preferences already stored are kept when saving others", async ({
    page,
  }) => {
    const owner = await createUserWithOrganization("write-deferred");
    const db = admin();
    const { error } = await db.from("notification_preferences").insert({
      organization_id: owner.organizationId,
      user_id: owner.id,
      category: "credential_expiring",
      in_app: false,
      email: true,
    });
    if (error) throw error;
    await signIn(page, owner);
    await page.goto("/app/notifications");
    await page.getByRole("switch", { name: "Failed syncs by email" }).click();
    await expect
      .poll(async () => {
        const { data } = await db
          .from("notification_preferences")
          .select("category, in_app, email")
          .eq("user_id", owner.id)
          .order("category");
        return data;
      })
      .toEqual(
        expect.arrayContaining([
          { category: "credential_expiring", in_app: false, email: true },
          { category: "sync_failed", in_app: true, email: true },
        ]),
      );
  });

  test("security finding workflow status persists and is audited", async ({ page }) => {
    const owner = await createUserWithOrganization("write-workflow");
    const clientId = await createOrganizationClient(owner.organizationId, "Synthetic WF Client");
    const connectionId = await createConnectionWithCapabilities(
      owner.organizationId,
      clientId,
      "Synthetic WF Azure",
      {},
    );
    const { subscriptionId, resourceId } = await createSubscriptionWithResource(
      owner.organizationId,
      clientId,
      connectionId,
    );
    const ext = `/subscriptions/x/providers/Microsoft.Security/assessments/${randomUUID()}`;
    const { data: finding, error } = await admin()
      .from("security_findings")
      .insert({
        organization_id: owner.organizationId,
        client_id: clientId,
        subscription_id: subscriptionId,
        resource_id: resourceId,
        rule_id: "defender.synthetic",
        source: "defender",
        external_id: ext,
        provider_identity: ext.toLowerCase(),
        provider_status: "Unhealthy",
        provider_status_at: new Date().toISOString(),
        dedupe_key: `defender:${ext.toLowerCase()}`,
        title: "Synthetic Defender finding",
        severity: "high",
        description: "Synthetic, labelled test row.",
      })
      .select("id")
      .single();
    if (error) throw error;
    await signIn(page, owner);
    await page.goto(`/app/security?finding=${finding.id}`);
    await choose(page, "finding-status", "Acknowledged");
    await page.locator("#finding-note").fill("Synthetic note");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect
      .poll(async () => {
        const { data } = await admin()
          .from("security_findings")
          .select("status")
          .eq("id", finding.id)
          .single();
        return data?.status;
      })
      .toBe("acknowledged");
    const { data: audit } = await admin()
      .from("audit_logs")
      .select("action")
      .eq("organization_id", owner.organizationId)
      .eq("action", "finding.status_changed");
    expect(audit?.length).toBe(1);
  });
  test("Azure Advisor recommendation workflow status persists and is audited", async ({ page }) => {
    const owner = await createUserWithOrganization("write-rec");
    const clientId = await createOrganizationClient(owner.organizationId, "Synthetic Rec Client");
    const connectionId = await createConnectionWithCapabilities(
      owner.organizationId,
      clientId,
      "Synthetic Rec Azure",
      {},
    );
    const { resourceId } = await createSubscriptionWithResource(
      owner.organizationId,
      clientId,
      connectionId,
    );
    const ext = `/subscriptions/x/providers/Microsoft.Advisor/recommendations/${randomUUID()}`;
    const { data: rec, error } = await admin()
      .from("recommendations")
      .insert({
        organization_id: owner.organizationId,
        client_id: clientId,
        resource_id: resourceId,
        rule_id: "advisor.synthetic",
        category: "reliability",
        priority: "high",
        title: "Synthetic Advisor recommendation",
        explanation: "Synthetic, labelled test row.",
        recommended_action: "None.",
        sources: ["advisor"],
        external_id: ext,
        provider_identity: ext.toLowerCase(),
        provider_status: "New",
        dedupe_key: `advisor:${ext.toLowerCase()}`,
      })
      .select("id")
      .single();
    if (error) throw error;
    await signIn(page, owner);
    await page.goto(`/app/recommendations?recommendation=${rec.id}`);
    await choose(page, "rec-status", "In progress");
    await page.locator("#rec-note").fill("Synthetic note");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect
      .poll(async () => {
        const { data } = await admin()
          .from("recommendations")
          .select("status, provider_status")
          .eq("id", rec.id)
          .single();
        return data;
      })
      // The workflow changes; Microsoft's state is untouched (PC-7).
      .toEqual({ status: "in_progress", provider_status: "New" });
    const { data: audit } = await admin()
      .from("audit_logs")
      .select("action")
      .eq("organization_id", owner.organizationId)
      .eq("action", "recommendation.status_changed");
    expect(audit?.length).toBe(1);
  });
});
