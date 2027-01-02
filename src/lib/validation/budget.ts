import { z } from "zod";

/** "50, 80, 100" as numbers; what is no number stays NaN, for the schema to refuse. */
export const parseThresholds = (text: string): number[] =>
  text
    .split(/[,\s]+/)
    .filter(Boolean)
    .map(Number);

/** Mirrors the `public.budgets` check constraints so users get errors before the database. */
export const budgetFormSchema = z
  .object({
    name: z.string().trim().min(2, "At least 2 characters").max(100),
    scopeType: z.enum(["organization", "client", "subscription", "project", "environment"], {
      error: "Choose what this budget covers",
    }),
    /** Undefined until somebody chose; null stands for all clients and is never assumed. */
    clientId: z.string().nullable().optional(),
    subscriptionId: z.string().nullable(),
    projectId: z.string().nullable(),
    environmentId: z.string().nullable(),
    amount: z.coerce.number<string>().positive("Must be greater than 0").max(999_999_999_999),
    currency: z.string().regex(/^[A-Z]{3}$/, "Three-letter ISO code, e.g. EUR"),
    period: z.enum(["monthly", "quarterly", "annual"]),
    thresholds: z
      .string()
      .transform((text) => [...new Set(parseThresholds(text))])
      .refine((values) => values.length > 0, "Choose at least one threshold")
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
    if (v.scopeType === "environment") {
      if (v.clientId === undefined)
        ctx.addIssue({
          code: "custom",
          path: ["clientId"],
          message: "Choose a client or all clients",
        });
      need("environmentId", "Select an environment");
    }
  });

export type BudgetFormInput = z.input<typeof budgetFormSchema>;
export type BudgetFormValues = z.output<typeof budgetFormSchema>;

/** Clears ids that do not belong to the chosen scope (matches the DB check constraint). */
export function normalizeBudgetScope<T extends BudgetFormValues>(
  v: T,
): Omit<T, "clientId"> & { clientId: string | null } {
  const s = v.scopeType;
  return {
    ...v,
    clientId: s === "organization" ? null : (v.clientId ?? null),
    subscriptionId: s === "subscription" ? v.subscriptionId : null,
    projectId: s === "project" ? v.projectId : null,
    environmentId: s === "environment" ? v.environmentId : null,
  };
}
