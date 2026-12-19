import { z } from "zod";

/** Mirrors the `public.budgets` check constraints so users get errors before the database. */
export const budgetFormSchema = z
  .object({
    name: z.string().trim().min(2, "At least 2 characters").max(100),
    scopeType: z.enum(["organization", "client", "subscription", "project", "environment"]),
    clientId: z.string().nullable(),
    subscriptionId: z.string().nullable(),
    projectId: z.string().nullable(),
    environmentId: z.string().nullable(),
    amount: z.coerce.number<string>().positive("Must be greater than 0").max(999_999_999_999),
    currency: z.string().regex(/^[A-Z]{3}$/, "Three-letter ISO code, e.g. EUR"),
    period: z.enum(["monthly", "quarterly", "annual"]),
    thresholds: z
      .string()
      .transform((s) =>
        s
          .split(/[,\s]+/)
          .filter(Boolean)
          .map(Number),
      )
      .refine((values) => values.length > 0, "At least one threshold")
      .refine((values) => values.length <= 8, "At most 8 thresholds")
      .refine(
        (values) => values.every((v) => Number.isInteger(v) && v >= 1 && v <= 200),
        "Enter whole percentages from 1 to 200.",
      ),
    active: z.boolean(),
  })
  .superRefine((v, ctx) => {
    const need = (
      field: "clientId" | "subscriptionId" | "projectId" | "environmentId",
      msg: string,
    ) => {
      if (!v[field]) ctx.addIssue({ code: "custom", path: [field], message: msg });
    };
    if (["client", "subscription", "project"].includes(v.scopeType))
      need("clientId", "Select a client");
    if (v.scopeType === "subscription") need("subscriptionId", "Select a subscription");
    if (v.scopeType === "project") need("projectId", "Select a project");
    if (v.scopeType === "environment") need("environmentId", "Select an environment");
  });

export type BudgetFormInput = z.input<typeof budgetFormSchema>;
export type BudgetFormValues = z.output<typeof budgetFormSchema>;

/** Clears ids that do not belong to the chosen scope (matches the DB check constraint). */
export function normalizeBudgetScope<T extends BudgetFormValues>(v: T): T {
  const s = v.scopeType;
  return {
    ...v,
    clientId: s === "organization" ? null : v.clientId,
    subscriptionId: s === "subscription" ? v.subscriptionId : null,
    projectId: s === "project" ? v.projectId : null,
    environmentId: s === "environment" ? v.environmentId : null,
  };
}
