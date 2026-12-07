/**
 * Plain, dependency-free email templates. Every interpolated value is HTML-escaped, and links
 * are only ever built by the application (never taken from user input).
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

function layout(title: string, paragraphs: string[], action?: { label: string; url: string }) {
  const body = paragraphs.map((p) => `<p style="margin:0 0 12px">${escapeHtml(p)}</p>`).join("");
  const button = action
    ? `<p style="margin:20px 0"><a href="${escapeHtml(action.url)}" style="background:#3b5bdb;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none;display:inline-block">${escapeHtml(action.label)}</a></p><p style="margin:0 0 12px;font-size:12px;color:#555">Or open this link: ${escapeHtml(action.url)}</p>`
    : "";
  return `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#1a1b25;max-width:560px;margin:0 auto;padding:24px"><p style="font-weight:600;margin:0 0 20px">CloudLedger</p><h1 style="font-size:18px;margin:0 0 16px">${escapeHtml(title)}</h1>${body}${button}<p style="margin:24px 0 0;font-size:12px;color:#555">You received this email because of your CloudLedger account. CloudLedger only reads cloud data; it never changes your resources.</p></body></html>`;
}

export function invitationEmail(input: {
  organizationName: string;
  inviterName: string;
  roleLabel: string;
  url: string;
  expiresAt: string;
}): RenderedEmail {
  const title = `Join ${input.organizationName} on CloudLedger`;
  const lines = [
    `${input.inviterName} invited you to the ${input.organizationName} workspace as ${input.roleLabel}.`,
    `The invitation expires on ${input.expiresAt.slice(0, 10)}. Sign in or create an account with this email address to accept it.`,
    "If you were not expecting this invitation, you can ignore this email.",
  ];
  return {
    subject: safeSubject(title),
    text: `${title}\n\n${lines.join("\n\n")}\n\n${input.url}\n`,
    html: layout(title, lines, { label: "Accept invitation", url: input.url }),
  };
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
  const lines = [
    context,
    input.body ?? "",
    "Manage which alerts you receive by email under Notifications.",
  ].filter(Boolean);
  return {
    subject: safeSubject(`CloudLedger: ${input.title}`),
    text: `${input.title}\n\n${lines.join("\n\n")}${input.url ? `\n\n${input.url}` : ""}\n`,
    html: layout(
      input.title,
      lines,
      input.url ? { label: "Open in CloudLedger", url: input.url } : undefined,
    ),
  };
}
