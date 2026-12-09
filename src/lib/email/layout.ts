/**
 * CloudLedger email design system: one layout for every email the product sends, whether the
 * application renders it (invitations, notifications) or Supabase Auth does (templates generated
 * from `auth-templates.ts` by `scripts/build-email-templates.ts`).
 *
 * Rules that keep it working in Gmail, Outlook (Windows, web, mobile) and Apple Mail:
 * - table layout, inline styles, a 600 px column that shrinks on small screens;
 * - no images at all (the logo is built from table cells), no web fonts, no scripts, no
 *   tracking pixels, no external resources of any kind;
 * - no HTML comments (Supabase Auth's template engine removes them), so no Outlook
 *   conditional comments: a coloured table cell carries the button in Outlook on Windows;
 * - light and dark colour schemes (`prefers-color-scheme` for Apple Mail and others,
 *   `[data-ogsc]` for Outlook.com); Gmail keeps the light design or inverts it itself;
 * - real text for everything that matters: heading, instructions, link and code are readable
 *   without styles, and every link is also shown as text.
 *
 * Values never reach the markup unescaped: the `Encoder` decides how text and URLs are written
 * (HTML-escaped for application emails; HTML-escaped static text plus `| html`-escaped Go
 * template values for Supabase Auth templates).
 */

export const BRAND = {
  name: "CloudLedger",
  tagline: "Read-only multi-cloud visibility for managed service providers",
  font: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
  mono: "'SFMono-Regular', Menlo, Consolas, 'Liberation Mono', 'Courier New', monospace",
  light: {
    page: "#f6f7f9",
    card: "#ffffff",
    border: "#e4e7ec",
    ink: "#0f172a",
    muted: "#5b6475",
    primary: "#3346d3",
    onPrimary: "#ffffff",
    codeBg: "#eef1fb",
    noticeBg: "#fff8e6",
    noticeBorder: "#e3b341",
  },
  dark: {
    page: "#0c1016",
    card: "#121821",
    border: "#273041",
    ink: "#e6e9ef",
    muted: "#a3acbb",
    link: "#8fa0ff",
    codeBg: "#1a2230",
    noticeBg: "#2a2312",
    noticeBorder: "#b8902f",
  },
} as const;

export type Block =
  | { type: "paragraph"; text: string; link?: { label: string; url: string } }
  | { type: "button"; label: string; url: string }
  | { type: "code"; label: string; code: string }
  | { type: "details"; rows: { label: string; value: string }[] }
  | { type: "notice"; title: string; lines: string[]; link?: { label: string; url: string } }
  | { type: "linkFallback"; url: string };

export interface EmailContent {
  /** Shown as the heading and the document title. */
  title: string;
  /** Inbox preview text (hidden in the body). */
  preheader: string;
  blocks: Block[];
  /** Why the recipient got this email; plain sentences. */
  footer: string[];
}

/** How values are written into the markup. */
export interface Encoder {
  /** Text content and attribute values (must escape `& < > " '`). */
  text(value: string): string;
  /** A URL in `href` and as visible text. */
  url(value: string): string;
}

const L = BRAND.light;
const D = BRAND.dark;

const css = (rules: Record<string, string | number>) =>
  Object.entries(rules)
    .map(([k, v]) => `${k}:${v}`)
    .join(";");

const textStyle = css({
  margin: "0 0 16px",
  "font-family": BRAND.font,
  "font-size": "15px",
  "line-height": "24px",
  color: L.ink,
});

function logo(): string {
  // The LogoMark (rounded square with ledger lines) as table cells, then the word mark.
  const bar = `<td style="${css({ width: "14px", height: "2px", "font-size": "0", "line-height": "0", "background-color": L.onPrimary })}">&nbsp;</td>`;
  const gap = `<td style="${css({ height: "4px", "font-size": "0", "line-height": "0" })}">&nbsp;</td>`;
  return [
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>`,
    `<td width="30" height="30" align="center" valign="middle" bgcolor="${L.primary}" aria-hidden="true" style="${css({ width: "30px", height: "30px", "background-color": L.primary, "border-radius": "8px" })}">`,
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center"><tr>${bar}</tr><tr>${gap}</tr><tr>${bar}</tr></table>`,
    `</td>`,
    `<td class="cl-text" style="${css({ "padding-left": "10px", "font-family": BRAND.font, "font-size": "18px", "line-height": "30px", "font-weight": "700", "letter-spacing": "-0.2px", color: L.ink })}">${BRAND.name}</td>`,
    `</tr></table>`,
  ].join("");
}

/**
 * A "bulletproof" button without conditional comments (Supabase Auth's template engine drops
 * HTML comments): the coloured, padded table cell renders in Outlook on Windows, the padded
 * link makes the whole button clickable everywhere else.
 */
function button(label: string, href: string): string {
  return [
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px"><tr>`,
    `<td align="center" bgcolor="${L.primary}" style="${css({ "background-color": L.primary, "border-radius": "8px" })}">`,
    `<a class="cl-button" href="${href}" target="_blank" rel="noopener noreferrer" style="${css({ display: "inline-block", padding: "13px 28px", "font-family": BRAND.font, "font-size": "15px", "font-weight": "600", "line-height": "20px", color: L.onPrimary, "text-decoration": "none", "border-radius": "8px" })}">${label}</a>`,
    `</td></tr></table>`,
  ].join("");
}

function renderBlock(block: Block, enc: Encoder): string {
  switch (block.type) {
    case "paragraph":
      return `<p class="cl-text" style="${textStyle}">${enc.text(block.text)}${
        block.link
          ? ` <a class="cl-link" href="${enc.url(block.link.url)}" target="_blank" rel="noopener noreferrer" style="${css({ color: L.primary, "font-weight": "600", "text-decoration": "underline" })}">${enc.text(block.link.label)}</a>`
          : ""
      }</p>`;
    case "button":
      return button(enc.text(block.label), enc.url(block.url));
    case "code":
      return [
        `<p class="cl-muted" style="${css({ margin: "0 0 8px", "font-family": BRAND.font, "font-size": "13px", "line-height": "20px", color: L.muted })}">${enc.text(block.label)}</p>`,
        `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px"><tr>`,
        `<td class="cl-code" style="${css({ padding: "14px 22px", "background-color": L.codeBg, "border-radius": "8px", "font-family": BRAND.mono, "font-size": "28px", "line-height": "34px", "font-weight": "700", "letter-spacing": "6px", color: L.ink })}">${enc.text(block.code)}</td>`,
        `</tr></table>`,
      ].join("");
    case "details":
      return [
        `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 20px">`,
        ...block.rows.map(
          (r) =>
            `<tr><td class="cl-muted" valign="top" style="${css({ padding: "4px 12px 4px 0", width: "120px", "font-family": BRAND.font, "font-size": "14px", "line-height": "22px", color: L.muted })}">${enc.text(r.label)}</td>` +
            `<td class="cl-text" valign="top" style="${css({ padding: "4px 0", "font-family": BRAND.font, "font-size": "14px", "line-height": "22px", "font-weight": "600", color: L.ink, "word-break": "break-word" })}">${enc.text(r.value)}</td></tr>`,
        ),
        `</table>`,
      ].join("");
    case "notice":
      return [
        `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:8px 0 24px"><tr>`,
        `<td class="cl-notice" style="${css({ padding: "16px 18px", "background-color": L.noticeBg, "border-left": `4px solid ${L.noticeBorder}`, "border-radius": "6px" })}">`,
        `<p class="cl-text" style="${css({ margin: "0 0 8px", "font-family": BRAND.font, "font-size": "15px", "line-height": "22px", "font-weight": "700", color: L.ink })}">${enc.text(block.title)}</p>`,
        ...block.lines.map(
          (line) =>
            `<p class="cl-text" style="${css({ margin: "0 0 6px", "font-family": BRAND.font, "font-size": "14px", "line-height": "22px", color: L.ink })}">${enc.text(line)}</p>`,
        ),
        block.link
          ? `<p style="${css({ margin: "10px 0 0", "font-family": BRAND.font, "font-size": "14px", "line-height": "22px" })}"><a class="cl-link" href="${enc.url(block.link.url)}" target="_blank" rel="noopener noreferrer" style="${css({ color: L.primary, "font-weight": "600", "text-decoration": "underline" })}">${enc.text(block.link.label)}</a></p>`
          : "",
        `</td></tr></table>`,
      ].join("");
    case "linkFallback":
      return [
        `<p class="cl-muted" style="${css({ margin: "0 0 4px", "font-family": BRAND.font, "font-size": "13px", "line-height": "20px", color: L.muted })}">If the button does not work, copy this link into your browser:</p>`,
        `<p style="${css({ margin: "0 0 20px", "font-family": BRAND.font, "font-size": "13px", "line-height": "20px", "word-break": "break-all" })}"><a class="cl-link" href="${enc.url(block.url)}" target="_blank" rel="noopener noreferrer" style="${css({ color: L.primary, "text-decoration": "underline" })}">${enc.url(block.url)}</a></p>`,
      ].join("");
  }
}

const STYLE = `
:root { color-scheme: light dark; supported-color-schemes: light dark; }
body { margin: 0; padding: 0; width: 100% !important; -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
table { border-collapse: collapse; mso-table-lspace: 0pt; mso-table-rspace: 0pt; }
a { color: ${L.primary}; }
@media only screen and (max-width: 620px) {
  .cl-container { width: 100% !important; }
  .cl-pad { padding: 28px 20px !important; }
  .cl-h1 { font-size: 21px !important; line-height: 28px !important; }
}
@media (prefers-color-scheme: dark) {
  .cl-body { background-color: ${D.page} !important; }
  .cl-card { background-color: ${D.card} !important; border-color: ${D.border} !important; }
  .cl-text { color: ${D.ink} !important; }
  .cl-muted { color: ${D.muted} !important; }
  .cl-link { color: ${D.link} !important; }
  .cl-code { background-color: ${D.codeBg} !important; color: ${D.ink} !important; }
  .cl-notice { background-color: ${D.noticeBg} !important; border-left-color: ${D.noticeBorder} !important; }
}
[data-ogsc] .cl-body { background-color: ${D.page} !important; }
[data-ogsc] .cl-card { background-color: ${D.card} !important; border-color: ${D.border} !important; }
[data-ogsc] .cl-text { color: ${D.ink} !important; }
[data-ogsc] .cl-muted { color: ${D.muted} !important; }
[data-ogsc] .cl-link { color: ${D.link} !important; }
[data-ogsc] .cl-code { background-color: ${D.codeBg} !important; color: ${D.ink} !important; }
[data-ogsc] .cl-notice { background-color: ${D.noticeBg} !important; }
`
  .trim()
  .replace(/\n\s*/g, " ");

/** The complete HTML document for one email. */
export function renderEmailHtml(content: EmailContent, enc: Encoder): string {
  const title = enc.text(content.title);
  return [
    `<!DOCTYPE html>`,
    `<html lang="en" dir="ltr">`,
    `<head>`,
    `<meta charset="utf-8">`,
    `<meta name="viewport" content="width=device-width, initial-scale=1">`,
    `<meta http-equiv="X-UA-Compatible" content="IE=edge">`,
    `<meta name="x-apple-disable-message-reformatting">`,
    `<meta name="format-detection" content="telephone=no, date=no, address=no, email=no, url=no">`,
    `<meta name="color-scheme" content="light dark">`,
    `<meta name="supported-color-schemes" content="light dark">`,
    `<title>${title}</title>`,
    `<style>${STYLE}</style>`,
    `</head>`,
    `<body class="cl-body" style="${css({ margin: "0", padding: "0", "background-color": L.page })}">`,
    `<div style="${css({ display: "none", "max-height": "0", overflow: "hidden", "mso-hide": "all", "font-size": "1px", "line-height": "1px", color: L.page, opacity: "0" })}">${enc.text(content.preheader)}</div>`,
    `<table role="presentation" class="cl-body" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${L.page}" style="${css({ "background-color": L.page })}"><tr><td align="center" style="padding:32px 12px">`,
    `<table role="presentation" class="cl-container" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px">`,
    `<tr><td style="padding:0 4px 20px">${logo()}</td></tr>`,
    `<tr><td class="cl-card cl-pad" bgcolor="${L.card}" style="${css({ padding: "36px 40px", "background-color": L.card, border: `1px solid ${L.border}`, "border-radius": "12px" })}">`,
    `<h1 class="cl-text cl-h1" style="${css({ margin: "0 0 18px", "font-family": BRAND.font, "font-size": "23px", "line-height": "31px", "font-weight": "700", color: L.ink })}">${title}</h1>`,
    ...content.blocks.map((b) => renderBlock(b, enc)),
    `</td></tr>`,
    `<tr><td style="padding:20px 8px 0">`,
    ...content.footer.map(
      (line) =>
        `<p class="cl-muted" style="${css({ margin: "0 0 8px", "font-family": BRAND.font, "font-size": "12px", "line-height": "18px", color: L.muted })}">${enc.text(line)}</p>`,
    ),
    `<p class="cl-muted" style="${css({ margin: "12px 0 0", "font-family": BRAND.font, "font-size": "12px", "line-height": "18px", color: L.muted })}">${BRAND.name} · ${BRAND.tagline}</p>`,
    `</td></tr>`,
    `</table>`,
    `</td></tr></table>`,
    `</body>`,
    `</html>`,
  ].join("\n");
}

/** The plain-text alternative (application emails; Supabase Auth sends HTML only). */
export function renderEmailText(content: EmailContent): string {
  const out: string[] = [BRAND.name, "", content.title, ""];
  for (const b of content.blocks) {
    if (b.type === "paragraph")
      out.push(b.link ? `${b.text} ${b.link.label}: ${b.link.url}` : b.text, "");
    else if (b.type === "button") out.push(`${b.label}: ${b.url}`, "");
    else if (b.type === "code") out.push(`${b.label} ${b.code}`, "");
    else if (b.type === "details") out.push(...b.rows.map((r) => `${r.label}: ${r.value}`), "");
    else if (b.type === "notice")
      out.push(b.title, ...b.lines, ...(b.link ? [`${b.link.label}: ${b.link.url}`] : []), "");
  }
  out.push("--", ...content.footer, `${BRAND.name} · ${BRAND.tagline}`);
  return out.join("\n") + "\n";
}
