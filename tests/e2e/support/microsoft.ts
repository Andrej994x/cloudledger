import type { Page } from "@playwright/test";

/**
 * Microsoft's answer to "Verify & connect" without Microsoft. The Server Function is replaced in
 * the browser: `answer` gets what the form would send and returns the result, after it stored
 * what the server would store. Nothing leaves the disposable stack.
 */
export async function answerConnect(
  page: Page,
  answer: (values: Record<string, unknown>) => Promise<object>,
) {
  const sent: Record<string, unknown>[] = [];
  await page.route("**/app/connections/new**", async (route) => {
    const request = route.request();
    if (request.method() !== "POST" || !request.headers()["next-action"]) return route.fallback();
    const [values] = JSON.parse(request.postData() ?? "[]") as Record<string, unknown>[];
    if (!values?.applicationId && !values?.sourceId) return route.fallback();
    sent.push(values);
    // The empty form is refused before anything else happens; only the shape of the answer is used.
    const refused = await route.fetch({ postData: "[{}]" });
    const body = await refused.text();
    if (!/^1:\{"ok":false/m.test(body)) throw new Error("Unexpected answer of the Server Function");
    const result = JSON.stringify(await answer(values));
    await route.fulfill({
      response: refused,
      body: body.replace(/^1:\{"ok":false.*$/m, () => `1:${result}`),
    });
  });
  return sent;
}

const at = () => new Date().toISOString();
const checked = (status: string) => ({ status, source: "connection_check", checkedAt: at() });
/** What the access check of Azure stores and returns; costs were refused. */
export const azureCheck = () => ({
  inventory: checked("available"),
  costs: checked("missing_permission"),
  resource_health: checked("available"),
  advisor: checked("available"),
});
export const graphCheck = () => ({
  directory_users: checked("available"),
  directory_groups: checked("available"),
  directory_applications: checked("available"),
  directory_service_principals: checked("available"),
});
export const graphPermissions = () => ({
  result: "read_only",
  write: [],
  extraRead: [],
  unclear: [],
  missing: [],
  checkedAt: at(),
});
