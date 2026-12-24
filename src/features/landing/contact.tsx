import { KeyRound, MailCheck } from "lucide-react";
import { contactConfig } from "@/server/contact";
import { ContactForm } from "./contact-form";
import { Section } from "./parts";

export function Contact() {
  return (
    <Section id="contact" titleId="contact-title">
      <div className="grid gap-x-16 gap-y-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:items-center">
        <div>
          <h2
            id="contact-title"
            className="text-[clamp(1.875rem,1.35rem+2.1vw,3.125rem)] leading-[1.08] font-semibold tracking-[-0.025em]"
          >
            Contact us
          </h2>
          <p className="mt-5 max-w-md text-base leading-relaxed text-pretty text-muted-foreground sm:text-lg">
            Ask about CloudLedger, the Azure connection or working with many clients.
          </p>
          <ul className="mt-8 grid max-w-md gap-4 text-[15px] leading-relaxed">
            <li className="flex gap-3.5">
              <MailCheck aria-hidden className="mt-0.5 size-5 shrink-0 text-primary" />
              The answer comes to the email address you enter.
            </li>
            <li className="flex gap-3.5">
              <KeyRound aria-hidden className="mt-0.5 size-5 shrink-0 text-primary" />
              Please do not send passwords, client secrets or customer data.
            </li>
          </ul>
        </div>
        <div className="rounded-2xl border bg-card p-5 shadow-sm sm:p-8">
          <ContactForm available={contactConfig() !== null} />
        </div>
      </div>
    </Section>
  );
}
