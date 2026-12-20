import "./env";
import { disposableStackProblem } from "../../support/disposable-stack-check";
import { buildTargetProblem, inlinedSupabaseUrls } from "./build-target";

/**
 * E2E tests create users and organizations, so they run only against a disposable stack
 * (the integration tests' check) and only on a build made for that stack. A server Playwright
 * does not start itself (E2E_BASE_URL) cannot be checked and is refused.
 */
export default async function globalSetup() {
  if (process.env.E2E_BASE_URL)
    throw new Error(
      "E2E refuses E2E_BASE_URL: the build behind an external server cannot be checked against the disposable stack.",
    );
  const problem =
    (await disposableStackProblem()) ??
    buildTargetProblem(inlinedSupabaseUrls(), process.env.NEXT_PUBLIC_SUPABASE_URL);
  if (problem)
    throw new Error(
      `E2E tests need a disposable stack and a build made for it: ${problem} See scripts/test-stack.mjs.`,
    );
}
