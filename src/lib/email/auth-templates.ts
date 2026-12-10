import { escapeHtml } from "./templates";
import { renderEmailHtml, type EmailContent, type Encoder } from "./layout";

/**
 * Branded Supabase Auth email templates (Go templates rendered by Supabase Auth itself).
 *
 * `scripts/build-email-templates.ts` writes them to `supabase/templates/*.html`; the files are
 * committed and referenced from `supabase/config.toml`. A unit test fails when the committed
 * files, the config subjects or the expiry wording drift from this module.
 *
 * Template values (`{{ .Email }}`, `{{ .ConfirmationURL }}` ...) are escaped by Supabase Auth's
 * template engine (Go `html/template`, contextual escaping; verified against the running stack
 * by `tests/integration/auth-emails.test.ts`). Only the variables in `ALLOWED_ACTIONS` may appear;
 * links are `{{ .ConfirmationURL }}` exactly as Supabase Auth builds it (token, type and
 * the validated `redirect_to`) or fixed paths on `{{ .SiteURL }}`. No template uses
 * `{{ .Data }}` (user metadata), `{{ .Token }}` outside the reauthentication and sign-in codes,
 * or `{{ .TokenHash }}`.
 */

export interface AuthEmailSettings {
  /** `[auth.email] otp_expiry`, seconds: lifetime of every emailed link and code. */
  otpExpirySeconds: number;
  /** `[auth.email] double_confirm_changes`: both addresses must confirm an email change. */
  doubleConfirmChanges: boolean;
}

export type AuthTemplateKind = "template" | "notification";

export interface AuthTemplate {
  /** Supabase name: `[auth.email.template.<name>]` or `[auth.email.notification.<name>]`. */
  name: string;
  kind: AuthTemplateKind;
  /** File under `supabase/templates/`. */
  file: string;
  subject: string;
  /** Plain-language description for docs and tests. */
  event: string;
  content: (s: AuthEmailSettings) => EmailContent;
}

/** Go template actions a template may contain (anything else fails the unit test). */
export const ALLOWED_ACTIONS = [
  "{{ .ConfirmationURL }}",
  "{{ .Email }}",
  "{{ .NewEmail }}",
  "{{ .OldEmail }}",
  "{{ .SiteURL }}",
  "{{ .Token }}",
  '{{ if eq .Provider "google" }}',
  '{{ else if eq .Provider "email" }}',
  '{{ if eq .FactorType "totp" }}',
  "{{ else }}",
  "{{ end }}",
  "{{ .Provider }}",
  "{{ .FactorType }}",
] as const;

/** "1 hour", "30 minutes", "24 hours": the configured lifetime in words. */
export function describeDuration(seconds: number): string {
  if (seconds % 3600 === 0) {
    const h = seconds / 3600;
    return `${h} hour${h === 1 ? "" : "s"}`;
  }
  if (seconds % 60 === 0) {
    const m = seconds / 60;
    return `${m} minute${m === 1 ? "" : "s"}`;
  }
  return `${seconds} seconds`;
}

const SECURITY_URL = "{{ .SiteURL }}/app/settings?tab=security";
const RESET_URL = "{{ .SiteURL }}/forgot-password";

const PROVIDER =
  '{{ if eq .Provider "google" }}Google{{ else if eq .Provider "email" }}Email and password{{ else }}{{ .Provider }}{{ end }}';
const FACTOR =
  '{{ if eq .FactorType "totp" }}Authenticator app{{ else }}{{ .FactorType }}{{ end }}';

const ignoreIfNotRequested = (what: string) =>
  `If you did not ${what}, you can ignore this email. Nothing changes unless the link is opened.`;

/** Footer shared by every Supabase Auth email. */
const footer = (reason: string) => [
  reason,
  "CloudLedger staff will never ask you for your password, your authenticator codes or the links in these emails.",
];

/** The "this wasn't me" box on every security notification. */
function unexpected(extra: string[] = []) {
  const steps = [
    "Reset your password.",
    "Under Settings → Security, choose Sign out everywhere, then remove any authenticator you do not recognize.",
    ...extra,
    "Tell your organization's CloudLedger owner or administrator.",
  ];
  return {
    type: "notice" as const,
    title: "Didn't make this change?",
    lines: [
      "Someone else may have access to your account. Act now:",
      ...steps.map((step, i) => `${i + 1}. ${step}`),
    ],
    link: { label: "Reset your password", url: RESET_URL },
  };
}

const reviewSecurity = {
  type: "paragraph" as const,
  text: "You can review your sessions, authenticators and sign-in methods at any time.",
  link: { label: "Open Settings → Security", url: SECURITY_URL },
};

export const AUTH_TEMPLATES: readonly AuthTemplate[] = [
  {
    name: "confirmation",
    kind: "template",
    file: "confirmation.html",
    subject: "Confirm your email address for CloudLedger",
    event: "Email verification after sign-up (and resend)",
    content: (s) => ({
      title: "Confirm your email address",
      preheader: "Confirm your email address to finish creating your CloudLedger account.",
      blocks: [
        {
          type: "paragraph",
          text: "Thanks for signing up for CloudLedger. Confirm that {{ .Email }} is your email address to finish creating your account.",
        },
        { type: "button", label: "Confirm email address", url: "{{ .ConfirmationURL }}" },
        {
          type: "paragraph",
          text: `This link works once and expires in ${describeDuration(s.otpExpirySeconds)}. After that, request a new one from the sign-in page.`,
        },
        { type: "linkFallback", url: "{{ .ConfirmationURL }}" },
        { type: "paragraph", text: ignoreIfNotRequested("create a CloudLedger account") },
      ],
      footer: footer(
        "You received this email because this address was used to sign up for CloudLedger.",
      ),
    }),
  },
  {
    name: "recovery",
    kind: "template",
    file: "recovery.html",
    subject: "Reset your CloudLedger password",
    event: "Password reset request",
    content: (s) => ({
      title: "Reset your password",
      preheader: "Use this link to choose a new CloudLedger password.",
      blocks: [
        {
          type: "paragraph",
          text: "We received a request to reset the password for the CloudLedger account {{ .Email }}.",
        },
        { type: "button", label: "Choose a new password", url: "{{ .ConfirmationURL }}" },
        {
          type: "paragraph",
          text: `This link works once and expires in ${describeDuration(s.otpExpirySeconds)}. Open it in the same browser where you requested it. If your account uses an authenticator app, you will still need a code from it.`,
        },
        { type: "linkFallback", url: "{{ .ConfirmationURL }}" },
        {
          type: "paragraph",
          text: "If you did not request a password reset, you can ignore this email: your password stays the same. If you receive these emails repeatedly without asking, tell your organization's CloudLedger owner or administrator.",
        },
      ],
      footer: footer(
        "You received this email because a password reset was requested for your CloudLedger account.",
      ),
    }),
  },
  {
    name: "email_change",
    kind: "template",
    file: "email_change.html",
    subject: "Confirm your new CloudLedger email address",
    event: "Email address change confirmation (sent to the current and the new address)",
    content: (s) => ({
      title: "Confirm your email address change",
      preheader: "Confirm the change of your CloudLedger sign-in email address.",
      blocks: [
        {
          type: "paragraph",
          text: "A change of the sign-in email address for a CloudLedger account was requested.",
        },
        {
          type: "details",
          rows: [
            { label: "Current address", value: "{{ .Email }}" },
            { label: "New address", value: "{{ .NewEmail }}" },
          ],
        },
        { type: "button", label: "Confirm email change", url: "{{ .ConfirmationURL }}" },
        {
          type: "paragraph",
          text: s.doubleConfirmChanges
            ? `Both addresses receive a confirmation email, and the change takes effect only after the links in both have been opened. This link works once and expires in ${describeDuration(s.otpExpirySeconds)}.`
            : `The change takes effect when this link is opened. It works once and expires in ${describeDuration(s.otpExpirySeconds)}.`,
        },
        { type: "linkFallback", url: "{{ .ConfirmationURL }}" },
        {
          type: "notice",
          title: "Didn't request this?",
          lines: [
            "Do not open the link. Your email address stays the same unless the change is confirmed.",
            "Someone who requested this was signed in to your account: reset your password and review your sessions under Settings → Security.",
          ],
          link: { label: "Reset your password", url: RESET_URL },
        },
      ],
      footer: footer(
        "You received this email because a change of a CloudLedger account's email address involves this address.",
      ),
    }),
  },
  {
    name: "reauthentication",
    kind: "template",
    file: "reauthentication.html",
    subject: "Your CloudLedger verification code",
    event: "Reauthentication code (before a password change)",
    content: (s) => ({
      title: "Confirm it's you",
      preheader: "Your CloudLedger verification code is inside.",
      blocks: [
        {
          type: "paragraph",
          text: "Enter this code in CloudLedger to confirm a sensitive change to your account, such as a new password.",
        },
        { type: "code", label: "Verification code", code: "{{ .Token }}" },
        {
          type: "paragraph",
          text: `The code works once and expires in ${describeDuration(s.otpExpirySeconds)}. Never share it: CloudLedger will never ask you for it by phone, chat or email.`,
        },
        {
          type: "notice",
          title: "Didn't request this code?",
          lines: [
            "Someone signed in to your account asked for it. Do not share the code.",
            "Reset your password and review your sessions under Settings → Security.",
          ],
          link: { label: "Reset your password", url: RESET_URL },
        },
      ],
      footer: footer(
        "You received this email because a verification code was requested for your CloudLedger account.",
      ),
    }),
  },
  {
    name: "invite",
    kind: "template",
    file: "invite.html",
    subject: "You have been invited to CloudLedger",
    event: "Account invitation sent by an operator from Supabase Auth (not used by the app)",
    content: (s) => ({
      title: "You have been invited to CloudLedger",
      preheader: "Accept the invitation to create your CloudLedger account.",
      blocks: [
        {
          type: "paragraph",
          text: "An account for {{ .Email }} was created on CloudLedger. Accept the invitation to choose a password and sign in.",
        },
        { type: "button", label: "Accept invitation", url: "{{ .ConfirmationURL }}" },
        {
          type: "paragraph",
          text: `This link works once and expires in ${describeDuration(s.otpExpirySeconds)}.`,
        },
        { type: "linkFallback", url: "{{ .ConfirmationURL }}" },
        {
          type: "paragraph",
          text: "If you were not expecting this invitation, you can ignore this email.",
        },
      ],
      footer: footer(
        "You received this email because an administrator invited this address to CloudLedger.",
      ),
    }),
  },
  {
    name: "magic_link",
    kind: "template",
    file: "magic_link.html",
    subject: "Your CloudLedger sign-in code",
    event:
      "Sign-in code (and link) emailed on request: confirms account deletion or a first password for an account without a password",
    content: (s) => ({
      title: "Your sign-in code",
      preheader: "Your CloudLedger sign-in code is inside.",
      blocks: [
        {
          type: "paragraph",
          text: "Enter this code in CloudLedger to confirm it's you ({{ .Email }}). CloudLedger asks for it before sensitive changes, such as deleting your account.",
        },
        { type: "code", label: "Sign-in code", code: "{{ .Token }}" },
        {
          type: "paragraph",
          text: `The code works once and expires in ${describeDuration(s.otpExpirySeconds)}. Never share it: CloudLedger will never ask you for it by phone, chat or email. If your account uses an authenticator app, you will still need a code from it.`,
        },
        {
          type: "notice",
          title: "Didn't request this code?",
          lines: [
            "Do not share the code. Without it nobody can sign in with this email.",
            "If you keep receiving codes you did not ask for, reset your password and review your sessions under Settings → Security.",
          ],
          link: { label: "Reset your password", url: RESET_URL },
        },
      ],
      footer: footer(
        "You received this email because a sign-in code was requested for this address.",
      ),
    }),
  },
  {
    name: "password_changed",
    kind: "notification",
    file: "password_changed_notification.html",
    subject: "Your CloudLedger password was changed",
    event: "Password changed (or first password set)",
    content: () => ({
      title: "Your password was changed",
      preheader: "The password for your CloudLedger account was just changed.",
      blocks: [
        {
          type: "paragraph",
          text: "The password for the CloudLedger account {{ .Email }} was just changed or set. If you did this, no action is needed.",
        },
        unexpected(),
        reviewSecurity,
      ],
      footer: footer(
        "You received this security notification because of a change to your CloudLedger account.",
      ),
    }),
  },
  {
    name: "email_changed",
    kind: "notification",
    file: "email_changed_notification.html",
    subject: "Your CloudLedger email address was changed",
    event: "Email address changed (sent to the previous address)",
    content: () => ({
      title: "Your email address was changed",
      preheader: "The sign-in email address of your CloudLedger account was changed.",
      blocks: [
        {
          type: "paragraph",
          text: "The sign-in email address of a CloudLedger account was changed. If you did this, no action is needed.",
        },
        {
          type: "details",
          rows: [
            { label: "Previous address", value: "{{ .OldEmail }}" },
            { label: "New address", value: "{{ .Email }}" },
          ],
        },
        {
          type: "notice",
          title: "Didn't make this change?",
          lines: [
            "Someone else may control your account, and this address can no longer be used to sign in or reset the password.",
            "Contact your organization's CloudLedger owner or administrator immediately so they can remove the account's access, and keep this email as a record.",
          ],
        },
      ],
      footer: footer(
        "You received this security notification because this address was the account's sign-in email.",
      ),
    }),
  },
  {
    name: "identity_linked",
    kind: "notification",
    file: "identity_linked_notification.html",
    subject: "A sign-in method was added to your CloudLedger account",
    event: "Sign-in method linked (for example Google)",
    content: () => ({
      title: "A sign-in method was added",
      preheader: "A new way to sign in was added to your CloudLedger account.",
      blocks: [
        {
          type: "paragraph",
          text: "A new sign-in method was added to the CloudLedger account {{ .Email }}. If you did this, no action is needed.",
        },
        { type: "details", rows: [{ label: "Sign-in method", value: PROVIDER }] },
        unexpected([
          "Under Settings → Account → Sign-in methods, remove the method you did not add.",
        ]),
        reviewSecurity,
      ],
      footer: footer(
        "You received this security notification because of a change to your CloudLedger account.",
      ),
    }),
  },
  {
    name: "identity_unlinked",
    kind: "notification",
    file: "identity_unlinked_notification.html",
    subject: "A sign-in method was removed from your CloudLedger account",
    event: "Sign-in method removed",
    content: () => ({
      title: "A sign-in method was removed",
      preheader: "A sign-in method was removed from your CloudLedger account.",
      blocks: [
        {
          type: "paragraph",
          text: "A sign-in method was removed from the CloudLedger account {{ .Email }}. If you did this, no action is needed.",
        },
        { type: "details", rows: [{ label: "Sign-in method", value: PROVIDER }] },
        unexpected(),
        reviewSecurity,
      ],
      footer: footer(
        "You received this security notification because of a change to your CloudLedger account.",
      ),
    }),
  },
  {
    name: "mfa_factor_enrolled",
    kind: "notification",
    file: "mfa_factor_enrolled_notification.html",
    subject: "An authenticator was added to your CloudLedger account",
    event: "Authenticator added (two-step verification)",
    content: () => ({
      title: "An authenticator was added",
      preheader: "A new authenticator was added to your CloudLedger account.",
      blocks: [
        {
          type: "paragraph",
          text: "A new authenticator for two-step verification was added to the CloudLedger account {{ .Email }}. If you did this, no action is needed.",
        },
        { type: "details", rows: [{ label: "Type", value: FACTOR }] },
        unexpected(),
        reviewSecurity,
      ],
      footer: footer(
        "You received this security notification because of a change to your CloudLedger account.",
      ),
    }),
  },
  {
    name: "mfa_factor_unenrolled",
    kind: "notification",
    file: "mfa_factor_unenrolled_notification.html",
    subject: "An authenticator was removed from your CloudLedger account",
    event: "Authenticator removed (two-step verification)",
    content: () => ({
      title: "An authenticator was removed",
      preheader: "An authenticator was removed from your CloudLedger account.",
      blocks: [
        {
          type: "paragraph",
          text: "An authenticator for two-step verification was removed from the CloudLedger account {{ .Email }}. Codes from it no longer work. If you did this, no action is needed.",
        },
        { type: "details", rows: [{ label: "Type", value: FACTOR }] },
        unexpected(),
        reviewSecurity,
      ],
      footer: footer(
        "You received this security notification because of a change to your CloudLedger account.",
      ),
    }),
  },
];

/** Escapes static text; `{{ ... }}` actions are kept verbatim for Supabase Auth to evaluate. */
function escapeOutsideActions(value: string): string {
  return value
    .split(/(\{\{[^{}]*\}\})/)
    .map((part, i) => (i % 2 === 1 ? part : escapeHtml(part)))
    .join("");
}

/**
 * Encoder for Go templates: static text is HTML-escaped, template actions are left for
 * Supabase Auth to fill in and escape.
 */
export const goTemplateEncoder: Encoder = { text: escapeOutsideActions, url: escapeOutsideActions };

export function renderAuthTemplate(t: AuthTemplate, s: AuthEmailSettings): string {
  return renderEmailHtml(t.content(s), goTemplateEncoder) + "\n";
}

/** Reads the settings the templates depend on from `supabase/config.toml` text. */
export function readAuthEmailSettings(configToml: string): AuthEmailSettings {
  const section = configToml.split(/^\[auth\.email\]\s*$/m)[1]?.split(/^\[/m)[0] ?? "";
  const expiry = /^otp_expiry\s*=\s*(\d+)/m.exec(section)?.[1];
  const double = /^double_confirm_changes\s*=\s*(true|false)/m.exec(section)?.[1];
  if (!expiry || !double) throw new Error("supabase/config.toml: [auth.email] settings not found");
  return { otpExpirySeconds: Number(expiry), doubleConfirmChanges: double === "true" };
}
