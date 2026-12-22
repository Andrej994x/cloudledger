import { Faq } from "./faq";
import { Hero } from "./hero";
import { Platform } from "./platform";
import { Problem } from "./problem";
import {
  FinalCta,
  HowItWorks,
  Integrations,
  Preview,
  SecurityPreview,
  Solutions,
} from "./sections";
import { SiteFrame } from "./site-frame";

/**
 * Public home page. Rendered on the server; only the header, the theme switch and the "pause
 * animations" button need client code. Every claim follows docs/PRODUCT_CONTRACT.md, and
 * docs/PUBLIC_SITE.md lists the rules for this content.
 */
export function LandingPage() {
  return (
    <SiteFrame>
      <Hero />
      <Problem />
      <Platform />
      <Preview />
      <HowItWorks />
      <Integrations />
      <Solutions />
      <SecurityPreview />
      <Faq />
      <FinalCta />
    </SiteFrame>
  );
}
