import { contactConfig } from "@/server/contact";
import { ContactForm } from "./contact-form";
import { Section } from "./parts";

export function Contact() {
  return (
    <Section id="contact" titleId="contact-title" tone="raised">
      <div className="mx-auto max-w-2xl">
        <div className="text-center">
          <h2
            id="contact-title"
            className="text-[clamp(1.875rem,1.35rem+2.1vw,3.125rem)] leading-[1.08] font-semibold tracking-[-0.025em]"
          >
            Contact us
          </h2>
          <p className="mx-auto mt-4 max-w-md text-base leading-relaxed text-balance text-muted-foreground sm:mt-5 sm:text-lg">
            Ask about CloudLedger, the Azure connection or working with many clients.
          </p>
        </div>
        <div className="mt-9 rounded-2xl border bg-card p-5 shadow-sm sm:mt-12 sm:p-8">
          <ContactForm available={contactConfig() !== null} />
        </div>
      </div>
    </Section>
  );
}
