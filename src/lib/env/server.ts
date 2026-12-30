import "server-only";
import { z } from "zod";

/**
 * Server-only configuration, validated on first use. Secrets never leave the server: this
 * module imports `server-only`, so bundling it into client code fails the build.
 */
const keyEntry = z
  .string()
  .regex(/^\d+:[A-Za-z0-9+/]+={0,2}$/, "expected <version>:<base64 key>")
  .transform((entry) => {
    const [version, key] = entry.split(":") as [string, string];
    return { version: Number(version), key: Buffer.from(key, "base64") };
  })
  .refine((e) => e.key.length === 32, "encryption keys must be 32 bytes (AES-256)");

const schema = z.object({
  SUPABASE_SECRET_KEY: z.string().min(20),
  CREDENTIAL_ENCRYPTION_KEYS: z
    .string()
    .min(1)
    .transform((v, ctx) => {
      const entries = v
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const parsed = entries.map((e) => keyEntry.safeParse(e));
      const bad = parsed.find((p) => !p.success);
      if (bad && !bad.success) {
        ctx.addIssue({ code: "custom", message: bad.error.issues[0]?.message ?? "invalid key" });
        return z.NEVER;
      }
      const keys = new Map(parsed.map((p) => [p.data!.version, p.data!.key]));
      // Of two keys with one version only the last would be used, and nobody would be told.
      if (keys.size !== parsed.length) {
        ctx.addIssue({ code: "custom", message: "every key needs its own version" });
        return z.NEVER;
      }
      return keys;
    }),
  CREDENTIAL_ENCRYPTION_KEY_VERSION: z.coerce.number().int().positive(),
  AZURE_MULTITENANT_CLIENT_ID: z
    .string()
    .uuid()
    .optional()
    .or(z.literal("").transform(() => undefined)),
  AZURE_MULTITENANT_CLIENT_SECRET: z
    .string()
    .optional()
    .or(z.literal("").transform(() => undefined)),
  EMAIL_TRANSPORT: z.enum(["file", "console", "mailpit", "none"]).default("console"),
  EMAIL_FROM: z.string().default("CloudLedger <notifications@cloudledger.localhost>"),
});

export type ServerEnv = z.infer<typeof schema>;

let cached: ServerEnv | null = null;

export function serverEnv(): ServerEnv {
  if (cached) return cached;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    // Report which variables are wrong without echoing their values.
    const fields = [...new Set(parsed.error.issues.map((i) => String(i.path[0])))].join(", ");
    throw new Error(`Invalid server configuration: ${fields}. See .env.example.`);
  }
  if (!parsed.data.CREDENTIAL_ENCRYPTION_KEYS.has(parsed.data.CREDENTIAL_ENCRYPTION_KEY_VERSION)) {
    throw new Error(
      "Invalid server configuration: CREDENTIAL_ENCRYPTION_KEY_VERSION is not present in CREDENTIAL_ENCRYPTION_KEYS.",
    );
  }
  cached = parsed.data;
  return cached;
}
