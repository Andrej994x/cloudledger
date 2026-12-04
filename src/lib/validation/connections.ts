import { z } from "zod";

/** Shared by the connection wizard (client) and the Server Functions (server). */

const guid = z
  .string()
  .trim()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "Enter a GUID");

export const connectionDetailsSchema = z.object({
  clientId: z.string().uuid("Choose a client"),
  displayName: z.string().trim().min(2, "At least 2 characters").max(100),
});

export const clientSecretSchema = z
  .string()
  .min(8, "The client secret looks too short")
  .max(512)
  // Copy/paste often adds surrounding whitespace; internal whitespace is never valid.
  .transform((v) => v.trim())
  .refine((v) => !/\s/.test(v), "The client secret cannot contain spaces");

const expiry = z
  .string()
  .optional()
  .transform((v) => (v ? v : undefined))
  .refine((v) => !v || /^\d{4}-\d{2}-\d{2}$/.test(v), "Use YYYY-MM-DD")
  .refine((v) => !v || v > new Date().toISOString().slice(0, 10), "The expiry date has passed");

export const servicePrincipalSchema = connectionDetailsSchema.extend({
  tenantId: guid,
  applicationId: guid,
  clientSecret: clientSecretSchema,
  secretExpiresOn: expiry,
});
export type ServicePrincipalInput = z.input<typeof servicePrincipalSchema>;

export const replaceSecretSchema = z.object({
  connectionId: z.string().uuid(),
  clientSecret: clientSecretSchema,
  secretExpiresOn: expiry,
});
export type ReplaceSecretInput = z.input<typeof replaceSecretSchema>;

export const consentStartSchema = connectionDetailsSchema;
export type ConsentStartInput = z.input<typeof consentStartSchema>;
