import { Contact } from "./contact";
import { Faq } from "./faq";
import { Hero } from "./hero";
import { Platform } from "./platform";
import { Problem } from "./problem";
import { FinalCta, HowItWorks, Integrations, SecurityPreview, Solutions } from "./sections";
import { SiteFrame } from "./site-frame";

/**
 * Public home page. Rendered on the server; only the header, the theme switch, the contact
 * form and the "pause animations" control need client code. Every claim follows docs/PRODUCT_CONTRACT.md, and
 * docs/PUBLIC_SITE.md lists the rules for this content.
 */
export function LandingPage() {
  return (
    <SiteFrame>
      <Hero />
      <Problem />
      <Platform />
      <Contact />
      <HowItWorks />
      <Integrations />
      <Solutions />
      <SecurityPreview />
      <Faq />
      <FinalCta />
    </SiteFrame>
  );
}
