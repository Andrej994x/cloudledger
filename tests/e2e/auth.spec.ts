import { expect, test, type Page } from "@playwright/test";
import { createConfirmedUser } from "./support/users";

async function signIn(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

test.describe("authentication", () => {
  test("the application requires a session", async ({ page }) => {
    await page.goto("/app/inventory");
    await expect(page).toHaveURL(/\/login\?next=%2Fapp%2Finventory/);
  });

  test("wrong credentials show a generic error", async ({ page }) => {
    const user = await createConfirmedUser("wrongpw");
    await signIn(page, user.email, "not-the-password-1A");
    await expect(page.getByText("Email or password is incorrect.")).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
  });

  test("sign-up validates the form before submitting", async ({ page }) => {
    await page.goto("/signup");
    await page.getByRole("button", { name: /create account/i }).click();
    await expect(page.getByText(/at least/i).first()).toBeVisible();
  });
});

test.describe("first run", () => {
  test("sign in, create an organization and a client, start an Azure connection", async ({
    page,
  }) => {
    const user = await createConfirmedUser("firstrun");
    await signIn(page, user.email, user.password);

    // New users have no organization yet and land on onboarding.
    await expect(page).toHaveURL(/\/onboarding/);
    await page.getByLabel("Organization name").fill("E2E Managed Services");
    await page.getByRole("button", { name: "Create organization" }).click();
    await expect(page).toHaveURL(/\/app\/connections\?welcome=1/);

    // Create a client.
    await page.goto("/app/clients");
    await page.getByRole("button", { name: /New client/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Name", { exact: true }).fill("Contoso E2E");
    await dialog.getByRole("button", { name: /Create|Save/ }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("main").getByText("Contoso E2E").first()).toBeVisible();

    // The wizard validates identifiers locally before anything is sent to Microsoft.
    await page.goto("/app/connections/new");
    await page.getByRole("combobox", { name: "Client", exact: true }).click();
    await page.getByRole("option", { name: "Contoso E2E" }).click();
    await page.getByLabel("Connection name").fill("Contoso production tenant");
    await page.getByRole("button", { name: /Continue/ }).click();
    await expect(
      page.getByRole("heading", { name: "Create a read-only service principal" }),
    ).toBeVisible();
    await expect(page.getByText("Required", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: /Enter credentials/ }).click();

    await page.getByLabel("Directory (tenant) ID").fill("not-a-guid");
    await page.getByLabel("Application (client) ID").fill("also-not-a-guid");
    await page.getByRole("button", { name: "Verify and connect" }).click();
    await expect(page.getByText("Enter a GUID").first()).toBeVisible();
    // Still on the credentials step: nothing was submitted.
    await expect(page.getByLabel("Client secret value")).toBeVisible();
  });
});
