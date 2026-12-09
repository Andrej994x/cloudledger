import { renderEmailHtml, renderEmailText, type EmailContent, type Encoder } from "./layout";

/**
 * Emails the application sends itself (invitations, notification alerts), on the shared
 * CloudLedger layout (`layout.ts`). Every interpolated value is HTML-escaped, and links are only
 * ever built by the application (never taken from user input).
 */
export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Strips characters that could break a subject line or inject headers. */
export function safeSubject(value: string): string {
  return value.replace(/[\r\n\t]+/g, " ").slice(0, 160);
}

const htmlEncoder: Encoder = { text: escapeHtml, url: escapeHtml };

function render(subject: string, content: EmailContent): RenderedEmail {
  return {
    subject: safeSubject(subject),
    text: renderEmailText(content),
    html: renderEmailHtml(content, htmlEncoder),
  };
}

/** "11 December 2026, 14:20 UTC" */
export function formatUtc(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const date = d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  const time = d.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  });
  return `${date}, ${time} UTC`;
}

const APP_FOOTER =
  "CloudLedger only reads cloud data; it never changes your resources. CloudLedger staff will never ask you for your password or authenticator codes.";

export function invitationEmail(input: {
  organizationName: string;
  inviterName: string;
  roleLabel: string;
  url: string;
  expiresAt: string;
}): RenderedEmail {
  const title = `Join ${input.organizationName} on CloudLedger`;
  return render(title, {
    title,
    preheader: `${input.inviterName} invited you to ${input.organizationName} on CloudLedger.`,
    blocks: [
      {
        type: "paragraph",
        text: `${input.inviterName} invited you to the ${input.organizationName} workspace on CloudLedger.`,
      },
      {
        type: "details",
        rows: [
          { label: "Organization", value: input.organizationName },
          { label: "Role", value: input.roleLabel },
          { label: "Expires", value: formatUtc(input.expiresAt) },
        ],
      },
      { type: "button", label: "Accept invitation", url: input.url },
      {
        type: "paragraph",
        text: "Sign in or create an account with this email address to accept. The link works once. Members who can see real cloud data also set up two-step verification with an authenticator app.",
      },
      { type: "linkFallback", url: input.url },
      {
        type: "paragraph",
        text: "If you were not expecting this invitation, you can ignore this email: nothing happens unless you accept it.",
      },
    ],
    footer: [
      "You received this email because someone invited this address to a CloudLedger organization.",
      APP_FOOTER,
    ],
  });
}

const SEVERITY_LABEL: Record<string, string> = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  low: "Low",
  info: "Information",
};

/**
 * One notification by email (G-03). Title and body come from the notification; the link is
 * built by the application from the notification's workspace-relative path.
 */
export function notificationEmail(input: {
  title: string;
  body: string | null;
  url: string | null;
  organizationName?: string;
  severity?: string;
}): RenderedEmail {
  const severity = input.severity ? SEVERITY_LABEL[input.severity] : undefined;
  const context = [
    input.organizationName ? `Organization: ${input.organizationName}` : null,
    severity ? `Severity: ${severity}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return render(`CloudLedger: ${input.title}`, {
    title: input.title,
    preheader: input.body ?? input.title,
    blocks: [
      ...(context ? [{ type: "paragraph" as const, text: context }] : []),
      ...(input.body ? [{ type: "paragraph" as const, text: input.body }] : []),
      ...(input.url
        ? [
            { type: "button" as const, label: "Open in CloudLedger", url: input.url },
            { type: "linkFallback" as const, url: input.url },
          ]
        : []),
    ],
    footer: [
      "You received this email because email alerts are turned on for your CloudLedger account. Manage which alerts you receive by email under Notifications.",
      APP_FOOTER,
    ],
  });
}
