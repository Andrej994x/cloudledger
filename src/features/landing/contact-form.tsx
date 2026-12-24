"use client";

import { CircleCheck, Loader2, Send } from "lucide-react";
import { useEffect, useRef, useState, type SyntheticEvent } from "react";
import { CredentialForm } from "@/components/shared/credential-form";
import { describedBy, FormField } from "@/components/shared/form-field";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { CAPTCHA_FAILED, useCaptcha } from "@/features/auth/captcha";
import { FormError, OFFLINE, useSingleFlight } from "@/features/auth/form-kit";
import { checkContact, type ContactErrors, type ContactValues } from "@/lib/validation/contact";
import { SiteLink } from "./parts";

const EMPTY: ContactValues = { email: "", message: "" };

/** What the visitor can do about each answer of /api/contact. */
const FAILURES: Record<number, string> = {
  400: "Check your email address and your message, then try again.",
  403: CAPTCHA_FAILED,
  429: "Too many messages were sent. Please try again later.",
};
const NOT_SENT = "Your message was not sent. It is still here: please try again in a few minutes.";

/** Email, message and send. The security check loads only once somebody uses the form. */
export function ContactForm({ available }: { available: boolean }) {
  const [values, setValues] = useState(EMPTY);
  const [errors, setErrors] = useState<ContactErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [used, setUsed] = useState(false);
  const [once, sending] = useSingleFlight();
  const captcha = useCaptcha("contact", used);
  const done = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (sent) done.current?.focus();
  }, [sent]);

  if (!available)
    return (
      <p role="status" className="py-6 text-muted-foreground">
        The contact form is not available at the moment. Please try again later.
      </p>
    );

  if (sent)
    return (
      <div ref={done} tabIndex={-1} role="status" className="py-8 text-center outline-none">
        <CircleCheck aria-hidden className="mx-auto size-10 text-success" />
        <p className="mt-4 text-xl font-semibold tracking-tight">Your message was sent</p>
        <p className="mt-2 text-muted-foreground">Thank you. We will answer by email.</p>
        <Button variant="outline" className="mt-6 h-11 px-5" onClick={() => setSent(false)}>
          Write another message
        </Button>
      </div>
    );

  const field = (name: keyof ContactValues) => ({
    id: `contact-${name}`,
    name,
    required: true,
    value: values[name],
    onChange: (e: { target: { value: string } }) => {
      setValues({ ...values, [name]: e.target.value });
      if (errors[name]) setErrors({ ...errors, [name]: undefined });
    },
    ...describedBy(
      `contact-${name}`,
      errors[name],
      name === "message" && !errors.message && "contact-message-hint",
    ),
  });

  const submit = once(async (form: HTMLFormElement) => {
    setFailure(null);
    const checked = checkContact(values);
    setErrors(checked.errors);
    const wrong = checked.errors.email ? "email" : checked.errors.message ? "message" : null;
    if (wrong) {
      form.querySelector<HTMLElement>(`[name=${wrong}]`)?.focus();
      return;
    }
    if (!captcha.ready) {
      setUsed(true);
      return;
    }
    try {
      const res = await fetch("/api/contact", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...checked.values, ...captcha.options }),
        signal: AbortSignal.timeout(25_000),
      });
      if (res.ok) {
        setValues(EMPTY);
        setSent(true);
      } else setFailure(FAILURES[res.status] ?? NOT_SENT);
    } catch {
      setFailure(navigator.onLine ? NOT_SENT : OFFLINE);
    } finally {
      captcha.reset();
    }
  });

  return (
    <CredentialForm
      aria-labelledby="contact-title"
      className="grid gap-5"
      onFocus={() => setUsed(true)}
      onSubmit={(e: SyntheticEvent<HTMLFormElement>) => {
        e.preventDefault();
        void submit(e.currentTarget);
      }}
    >
      <FormField label="Your email address" htmlFor="contact-email" error={errors.email}>
        <Input
          {...field("email")}
          type="email"
          autoComplete="email"
          placeholder="name@example.com"
          className="h-11 text-base"
        />
      </FormField>
      <FormField
        label="Message"
        htmlFor="contact-message"
        error={errors.message}
        hint="Please don’t include passwords or secrets."
      >
        <Textarea {...field("message")} rows={6} className="min-h-36 text-base" />
      </FormField>
      {captcha.element}
      <FormError message={failure} />
      <Button
        type="submit"
        disabled={sending || (used && !captcha.ready)}
        aria-busy={sending || undefined}
        className="h-12 text-base sm:justify-self-start sm:px-7"
      >
        {sending ? <Loader2 aria-hidden className="animate-spin" /> : <Send aria-hidden />}
        {sending ? "Sending…" : "Send message"}
      </Button>
      <p className="text-xs leading-relaxed text-muted-foreground">
        We use your address and message only to answer you. See the{" "}
        <SiteLink href="/privacy" className="underline underline-offset-2 hover:text-foreground">
          Privacy Policy
        </SiteLink>
        .
      </p>
    </CredentialForm>
  );
}
