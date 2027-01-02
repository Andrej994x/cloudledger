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

/**
 * Whether the first synchronization is queued as soon as the connection is stored. The wizard
 * sends false: there it starts with the last action, after the review.
 */
const startSync = z.boolean().default(true);

export const servicePrincipalSchema = connectionDetailsSchema.extend({
  tenantId: guid,
  applicationId: guid,
  clientSecret: clientSecretSchema,
  secretExpiresOn: expiry,
  startSync,
});
export type ServicePrincipalInput = z.input<typeof servicePrincipalSchema>;

/** Said where a confirmation is missing, in the form and by the server. */
export const CONFIRM_DIRECTORY = "Confirm that CloudLedger may read this directory";

/** Facts the person has to confirm before a tenant is read (plan 3.7, GR-04). */
export const GRAPH_WARNINGS = [
  "other_tenant",
  "tenant_in_other_clients",
  "unseen_clients",
] as const;
export type GraphWarningCode = (typeof GRAPH_WARNINGS)[number];

export const graphConnectionSchema = connectionDetailsSchema.extend({
  tenantId: guid,
  applicationId: guid,
  clientSecret: clientSecretSchema,
  secretExpiresOn: expiry,
  wholeTenant: z.literal(true, { message: CONFIRM_DIRECTORY }),
  confirmed: z.array(z.enum(GRAPH_WARNINGS)).max(GRAPH_WARNINGS.length).default([]),
  startSync,
});
export type GraphConnectionInput = z.input<typeof graphConnectionSchema>;

const sharedIdentity = z.literal(true, {
  message: "Confirm that one secret is used for both services",
});

/** One new application for Azure and Microsoft Graph of one client (GR-11). */
export const sharedApplicationSchema = graphConnectionSchema.extend({ sharedIdentity });
export type SharedApplicationInput = z.input<typeof sharedApplicationSchema>;

/**
 * The other service with the application of an existing connection. Tenant, application, client
 * and secret come from that connection. `wholeTenant` is required when Microsoft Graph is added.
 */
export const storedApplicationSchema = z.object({
  sourceId: z.string().uuid("Choose a connection"),
  displayName: connectionDetailsSchema.shape.displayName,
  sharedIdentity,
  wholeTenant: z.boolean().default(false),
  confirmed: graphConnectionSchema.shape.confirmed,
  startSync,
});
export type StoredApplicationInput = z.input<typeof storedApplicationSchema>;

export const replaceSecretSchema = z.object({
  connectionId: z.string().uuid(),
  clientSecret: clientSecretSchema,
  secretExpiresOn: expiry,
});
export type ReplaceSecretInput = z.input<typeof replaceSecretSchema>;

export const consentStartSchema = connectionDetailsSchema.extend({
  /** "Both" with two App Registrations: the directory follows after the consent. */
  thenDirectory: z.boolean().optional(),
});
export type ConsentStartInput = z.input<typeof consentStartSchema>;
