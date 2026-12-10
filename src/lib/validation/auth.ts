import { z } from "zod";
import { PASSWORD_MAX_BYTES, PASSWORD_MIN_BYTES, utf8Length } from "@/lib/validation/password";

const email = z
  .string()
  .trim()
  .toLowerCase()
  .min(1, "Enter your email address")
  .email("Enter a valid email address, like name@example.com")
  .max(254, "That email address is too long");

/** A normalized (trimmed, lowercase) email address. */
export const emailSchema = email;

/**
 * The Supabase Auth policy in supabase/config.toml: 16–72 UTF-8 bytes, an ASCII lowercase
 * letter, uppercase letter and digit. Lengths are bytes, exactly as Supabase Auth counts them;
 * see src/lib/validation/password.ts and tests/unit/password-policy.test.ts.
 */
export const passwordSchema = z
  .string()
  .refine((p) => utf8Length(p) >= PASSWORD_MIN_BYTES, {
    message: `Use at least ${PASSWORD_MIN_BYTES} bytes (accented letters and other scripts count as 2–4)`,
  })
  .refine((p) => utf8Length(p) <= PASSWORD_MAX_BYTES, {
    message: `Use at most ${PASSWORD_MAX_BYTES} bytes (accented letters and other scripts count as 2–4)`,
  })
  .regex(/[a-z]/, "Include a lowercase letter")
  .regex(/[A-Z]/, "Include an uppercase letter")
  .regex(/[0-9]/, "Include a number");

const confirmField = z.string().min(1, "Confirm your password");
const passwordsMatch = {
  path: ["confirm"],
  message: "Passwords do not match",
};

export const loginSchema = z.object({
  email,
  password: z
    .string()
    .min(1, "Enter your password")
    .max(PASSWORD_MAX_BYTES * 4),
});
export type LoginValues = z.infer<typeof loginSchema>;

export const signupSchema = z
  .object({
    fullName: z.string().trim().min(1, "Enter your name").max(120, "Use at most 120 characters"),
    email,
    password: passwordSchema,
    confirm: confirmField,
    acceptTerms: z.boolean().refine((v) => v, {
      message: "Accept the Terms of Service and Privacy Policy to continue",
    }),
  })
  .refine((v) => v.password === v.confirm, passwordsMatch);
export type SignupValues = z.infer<typeof signupSchema>;

export const emailOnlySchema = z.object({ email });
export type EmailOnlyValues = z.infer<typeof emailOnlySchema>;
export const forgotPasswordSchema = emailOnlySchema;
export type ForgotPasswordValues = EmailOnlyValues;

export const resetPasswordSchema = z
  .object({ password: passwordSchema, confirm: confirmField })
  .refine((v) => v.password === v.confirm, passwordsMatch);
export type ResetPasswordValues = z.infer<typeof resetPasswordSchema>;
