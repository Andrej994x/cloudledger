import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ALLOWED_ACTIONS,
  AUTH_TEMPLATES,
  describeDuration,
  goTemplateEncoder,
  readAuthEmailSettings,
  renderAuthTemplate,
} from "@/lib/email/auth-templates";

const root = process.cwd();
const config = readFileSync(path.join(root, "supabase", "config.toml"), "utf8");
const settings = readAuthEmailSettings(config);
const committed = (file: string) =>
  readFileSync(path.join(root, "supabase", "templates", file), "utf8");

/** The `[section]` body of config.toml. */
function section(name: string): string {
  const start = config.indexOf(`[${name}]\n`);
  if (start < 0) return "";
  const rest = config.slice(start + name.length + 3);
  return rest.slice(0, rest.search(/^\[/m) === -1 ? undefined : rest.search(/^\[/m));
}

/** Supabase Auth email types (docs: Auth → Email templates); phone_changed is phone-only. */
const SUPPORTED = {
  template: [
    "confirmation",
    "invite",
    "magic_link",
    "email_change",
    "recovery",
    "reauthentication",
  ],
  notification: [
    "password_changed",
    "email_changed",
    "identity_linked",
    "identity_unlinked",
    "mfa_factor_enrolled",
    "mfa_factor_unenrolled",
  ],
};

describe("Supabase Auth templates", () => {
  it("brand every supported email type (phone sign-in is disabled, so no phone_changed)", () => {
    expect(
      AUTH_TEMPLATES.filter((t) => t.kind === "template")
        .map((t) => t.name)
        .sort(),
    ).toEqual([...SUPPORTED.template].sort());
    expect(
      AUTH_TEMPLATES.filter((t) => t.kind === "notification")
        .map((t) => t.name)
        .sort(),
    ).toEqual([...SUPPORTED.notification].sort());
    expect(section("auth.sms")).toMatch(/^enabled = false/m);
  });

  it.each(AUTH_TEMPLATES.map((t) => [t.name, t] as const))(
    "%s: committed file is up to date (pnpm email:templates)",
    (_, t) => {
      expect(committed(t.file)).toBe(renderAuthTemplate(t, settings));
    },
  );

  it.each(AUTH_TEMPLATES.map((t) => [t.name, t] as const))(
    "%s: config.toml points Supabase Auth at the file with the same subject",
    (_, t) => {
      const body = section(`auth.email.${t.kind}.${t.name}`);
      expect(body).toContain(`subject = "${t.subject}"`);
      expect(body).toContain(`content_path = "./supabase/templates/${t.file}"`);
      if (t.kind === "notification") expect(body).toMatch(/^enabled = true/m);
      expect(t.subject).toContain("CloudLedger");
      expect(t.subject).not.toContain("{{");
    },
  );

  it.each(AUTH_TEMPLATES.map((t) => [t.name, t] as const))(
    "%s: only allowed template actions, no external resources, safe links",
    (_, t) => {
      const html = committed(t.file);
      for (const action of html.match(/\{\{[^}]*\}\}/g) ?? [])
        expect(ALLOWED_ACTIONS as readonly string[]).toContain(action);
      // No user metadata, token hash, or code outside the reauthentication email.
      expect(html).not.toMatch(/\.Data\b|\.TokenHash\b|\.RedirectTo\b/);
      if (t.name !== "reauthentication" && t.name !== "magic_link")
        expect(html).not.toContain("{{ .Token }}");
      // Ifs and ends balance.
      expect((html.match(/\{\{ if /g) ?? []).length).toBe(
        (html.match(/\{\{ end \}\}/g) ?? []).length,
      );
      // Self-contained: no images, scripts, stylesheets, fonts or tracking.
      expect(html).not.toMatch(/<img|<script|<link|<iframe|<form|@import|url\(|src=/i);
      // HTML comments are removed by Supabase Auth's template engine; none are relied on.
      expect(html).not.toContain("<!--");
      for (const [, href] of html.matchAll(/href="([^"]*)"/g))
        expect(href).toMatch(/^\{\{ \.(ConfirmationURL|SiteURL) \}\}(\/[\w/?=&.-]*)?$/);
      expect(html).toContain('<html lang="en"');
      expect(html).toContain('<meta name="color-scheme" content="light dark">');
      expect(html).toContain("@media (prefers-color-scheme: dark)");
      expect(html).toContain("max-width:600px");
    },
  );

  it("links in emails with a button are also shown as text", () => {
    for (const t of AUTH_TEMPLATES.filter(
      // Code-only emails: the reauthentication code and the sign-in code (OD-09), which must
      // be entered in the browser that asked for it.
      (x) => x.kind === "template" && x.name !== "reauthentication" && x.name !== "magic_link",
    )) {
      const html = committed(t.file);
      expect(html.match(/href="\{\{ \.ConfirmationURL \}\}"/g)?.length, t.name).toBe(2);
      expect(html, t.name).toContain(">{{ .ConfirmationURL }}</a>");
    }
  });

  it("security notifications tell the recipient what to do if the change was not theirs", () => {
    for (const t of AUTH_TEMPLATES.filter((x) => x.kind === "notification")) {
      const html = committed(t.file);
      expect(html, t.name).toContain("Didn&#39;t make this change?");
      expect(html, t.name).toMatch(/owner or administrator/);
    }
  });

  it("states the configured link and code lifetime, never a different one", () => {
    const words = `expires in ${describeDuration(settings.otpExpirySeconds)}`;
    for (const t of AUTH_TEMPLATES.filter((x) => x.kind === "template")) {
      const html = committed(t.file);
      expect(html, t.name).toContain(words);
      expect(
        html.match(/expires in [^.<]*/g)?.every((m) => m === words),
        t.name,
      ).toBe(true);
    }
    // Different settings produce different wording.
    const recovery = AUTH_TEMPLATES.find((t) => t.name === "recovery")!;
    expect(renderAuthTemplate(recovery, { ...settings, otpExpirySeconds: 900 })).toContain(
      "expires in 15 minutes",
    );
  });

  it("describes the email change rules that are configured", () => {
    const change = AUTH_TEMPLATES.find((t) => t.name === "email_change")!;
    expect(settings.doubleConfirmChanges).toBe(true);
    expect(committed(change.file)).toContain("Both addresses receive a confirmation email");
    expect(renderAuthTemplate(change, { ...settings, doubleConfirmChanges: false })).not.toContain(
      "Both addresses",
    );
  });

  it("keeps the reauthentication code out of the subject", () => {
    for (const t of AUTH_TEMPLATES) expect(t.subject).not.toMatch(/Token|\{\{/);
  });

  it("escapes static text but keeps template actions intact", () => {
    expect(goTemplateEncoder.text(`a < b & "c" {{ .Email }}`)).toBe(
      "a &lt; b &amp; &quot;c&quot; {{ .Email }}",
    );
    expect(goTemplateEncoder.text('{{ if eq .Provider "google" }}G{{ end }}')).toBe(
      '{{ if eq .Provider "google" }}G{{ end }}',
    );
  });

  it("formats durations", () => {
    expect(describeDuration(3600)).toBe("1 hour");
    expect(describeDuration(86400)).toBe("24 hours");
    expect(describeDuration(60)).toBe("1 minute");
    expect(describeDuration(90)).toBe("90 seconds");
  });

  it("reads the settings from config.toml and refuses a config without them", () => {
    expect(settings.otpExpirySeconds).toBeGreaterThan(0);
    expect(() => readAuthEmailSettings("[auth]\nsite_url = 'x'\n")).toThrow();
  });
});
