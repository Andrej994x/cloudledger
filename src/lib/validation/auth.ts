import { z } from "zod";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/lib/validation/password";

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
 * Mirrors the Supabase Auth policy in supabase/config.toml (length 10, mixed case, digit);
 * see src/lib/validation/password.ts and tests/unit/password-policy.test.ts.
 */
export const passwordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `Use at least ${PASSWORD_MIN_LENGTH} characters`)
  .refine((p) => new TextEncoder().encode(p).length <= PASSWORD_MAX_LENGTH, {
    message: `Use at most ${PASSWORD_MAX_LENGTH} characters`,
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
    .max(PASSWORD_MAX_LENGTH * 4),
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
