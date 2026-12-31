import { z } from "zod";
import { ROLES } from "@/lib/permissions";

const int = (min: number, max: number) =>
  z.coerce
    .number<string>()
    .int("Whole number")
    .min(min, `At least ${min}`)
    .max(max, `At most ${max}`);

/** Organization profile; mirrors the `public.organizations` check constraints. */
export const organizationFormSchema = z.object({
  name: z.string().trim().min(2, "At least 2 characters").max(80),
  type: z.enum(["msp", "consulting", "internal_it", "other"]),
  defaultCurrency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/, "Three-letter ISO code, e.g. EUR"),
  timezone: z
    .string()
    .min(1)
    .max(64)
    .refine((tz) => {
      try {
        new Intl.DateTimeFormat("en", { timeZone: tz });
        return true;
      } catch {
        return false;
      }
    }, "Unknown time zone"),
});
export type OrganizationFormInput = z.input<typeof organizationFormSchema>;
export type OrganizationFormValues = z.output<typeof organizationFormSchema>;

/**
 * Sync cadence and retention. The database stores these as JSON and the worker and
 * `apply_retention()` read them, so bounds are enforced here.
 */
export const dataSettingsSchema = z
  .object({
    syncIntervalHours: int(1, 168),
    staleAfterHours: int(2, 336),
    credentialAlertDays: int(8, 180),
    identityHistoryDays: int(30, 365),
    metricsDays: int(7, 400),
    changesDays: int(30, 730),
    syncEventsDays: int(7, 365),
    notificationsDays: int(7, 365),
  })
  .refine((v) => v.staleAfterHours > v.syncIntervalHours, {
    path: ["staleAfterHours"],
    message: "Must be longer than the sync interval",
  });
export type DataSettingsInput = z.input<typeof dataSettingsSchema>;
export type DataSettingsValues = z.output<typeof dataSettingsSchema>;

export const inviteFormSchema = z
  .object({
    email: z.string().trim().toLowerCase().email("Enter a valid email address").max(254),
    role: z.enum(ROLES),
    /** Never assumed: "all" also covers clients added later. */
    clientAccess: z.enum(["all", "restricted"], { error: "Choose which clients they can see" }),
    clientIds: z.array(z.string()).max(200),
  })
  .refine((v) => v.clientAccess === "all" || v.clientIds.length > 0, {
    path: ["clientIds"],
    message: "Choose at least one client",
  });
export type InviteFormValues = z.output<typeof inviteFormSchema>;

export const profileFormSchema = z.object({
  fullName: z
    .string()
    .trim()
    .max(120, "At most 120 characters")
    .transform((v) => (v === "" ? null : v)),
});
export type ProfileFormInput = z.input<typeof profileFormSchema>;
export type ProfileFormValues = z.output<typeof profileFormSchema>;
