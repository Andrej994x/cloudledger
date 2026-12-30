import { z } from "zod";

/** Empty strings from text inputs become null, matching nullable database columns. */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `At most ${max} characters`)
    .transform((v) => (v === "" ? null : v));

const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Hex color, e.g. #3b5bdb");

const tagList = (max: number) =>
  z
    .string()
    .transform((s) => [
      ...new Set(
        s
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean),
      ),
    ])
    .pipe(
      z.array(z.string().max(64, "Each tag at most 64 characters")).max(max, `At most ${max} tags`),
    );

/** Mirrors the `public.clients` check constraints. */
export const clientFormSchema = z.object({
  name: z.string().trim().min(2, "At least 2 characters").max(100),
  description: optionalText(1000),
  industry: optionalText(80),
  color,
  contactName: optionalText(120),
  contactEmail: optionalText(254).refine(
    (v) => v === null || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v),
    "Enter a valid email address",
  ),
  contactPhone: optionalText(40),
  website: optionalText(300).refine(
    (v) => v === null || /^https?:\/\//i.test(v),
    "Must start with http:// or https://",
  ),
  tags: tagList(20),
  notes: optionalText(5000),
});
export type ClientFormInput = z.input<typeof clientFormSchema>;
export type ClientFormValues = z.output<typeof clientFormSchema>;

/** Mirrors the `public.projects` check constraints. */
export const projectFormSchema = z.object({
  clientId: z.string().min(1, "Select a client"),
  name: z.string().trim().min(2, "At least 2 characters").max(100),
  description: optionalText(1000),
  ownerName: optionalText(120),
  color,
});
export type ProjectFormInput = z.input<typeof projectFormSchema>;
export type ProjectFormValues = z.output<typeof projectFormSchema>;

/** Mirrors the `public.classification_rules` check constraints. */
export const classificationRuleSchema = z
  .object({
    name: z.string().trim().min(2, "At least 2 characters").max(100),
    /** Null means the whole organization, so it has to be chosen and is never assumed. */
    clientId: z.string({ error: "Choose where this rule applies" }).nullable(),
    matchType: z.enum(["tag", "resource_group", "subscription", "name_pattern"]),
    matchKey: optionalText(128),
    matchValue: z.string().trim().min(1, "Required").max(256),
    projectId: z.string().nullable(),
    environmentId: z.string().nullable(),
    priority: z.coerce
      .number<string>()
      .int("Whole number")
      .min(0, "0 or more")
      .max(32_767, "At most 32767"),
    enabled: z.boolean(),
  })
  .superRefine((v, ctx) => {
    if (!v.projectId && !v.environmentId)
      ctx.addIssue({
        code: "custom",
        path: ["environmentId"],
        message: "Assign a project, an environment or both",
      });
    if (v.projectId && !v.clientId)
      ctx.addIssue({
        code: "custom",
        path: ["clientId"],
        message: "Project rules must be limited to the project's client",
      });
    if (v.matchType === "tag" && !v.matchKey)
      ctx.addIssue({ code: "custom", path: ["matchKey"], message: "Tag name is required" });
  });
export type ClassificationRuleFormInput = z.input<typeof classificationRuleSchema>;
export type ClassificationRuleFormValues = z.output<typeof classificationRuleSchema>;

/** Mirrors the `public.governance_policies` check constraints. */
export const governancePolicySchema = z.object({
  requiredTags: tagList(20),
  requireEnvironment: z.boolean(),
  requireProject: z.boolean(),
  requireBudget: z.boolean(),
  enabled: z.boolean(),
});
export type GovernancePolicyFormInput = z.input<typeof governancePolicySchema>;
export type GovernancePolicyFormValues = z.output<typeof governancePolicySchema>;
