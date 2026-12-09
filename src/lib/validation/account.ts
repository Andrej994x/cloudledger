import { z } from "zod";
import { emailSchema, passwordSchema } from "@/lib/validation/auth";
import { PASSWORD_MAX_LENGTH } from "@/lib/validation/password";

/**
 * Account settings forms. Supabase Auth enforces the same rules again (password policy,
 * current password, reauthentication); these give immediate, specific feedback.
 */

const confirm = z.string().min(1, "Confirm your new password");
const mismatch = { path: ["confirm"], message: "Passwords do not match" };

/** New email address; must differ from the current one. */
export function changeEmailSchema(currentEmail: string) {
  return z.object({
    email: emailSchema.refine((e) => e !== currentEmail.trim().toLowerCase(), {
      message: "That is already your email address",
    }),
  });
}
export type ChangeEmailValues = z.infer<ReturnType<typeof changeEmailSchema>>;

/** Change an existing password: the current one is verified by Supabase Auth. */
export const changePasswordSchema = z
  .object({
    currentPassword: z
      .string()
      .min(1, "Enter your current password")
      .max(PASSWORD_MAX_LENGTH * 4),
    password: passwordSchema,
    confirm,
  })
  .refine((v) => v.password === v.confirm, mismatch)
  .refine((v) => v.password !== v.currentPassword, {
    path: ["password"],
    message: "Choose a password different from your current one",
  });
export type ChangePasswordValues = z.infer<typeof changePasswordSchema>;

/** First password for an account that signs in with Google only. */
export const setPasswordSchema = z
  .object({ password: passwordSchema, confirm })
  .refine((v) => v.password === v.confirm, mismatch);
export type SetPasswordValues = z.infer<typeof setPasswordSchema>;

/** Six-digit code from the reauthentication email. */
export const verificationCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, "Enter the 6-digit code from the email");

/** Typed confirmation for account deletion: the account's email address. */
export function deleteAccountSchema(email: string) {
  return z.object({
    confirmEmail: z
      .string()
      .trim()
      .min(1, "Type your email address to confirm")
      .refine((v) => v.toLowerCase() === email.trim().toLowerCase(), {
        message: "This does not match your email address",
      }),
    password: z.string().max(PASSWORD_MAX_LENGTH * 4),
  });
}
export type DeleteAccountValues = z.infer<ReturnType<typeof deleteAccountSchema>>;
