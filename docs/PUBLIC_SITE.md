# Public website

Rules for the home page (`/`), the Security & Trust page (`/security`), their metadata and the
banner of the public demo. The code is in `src/features/landing`.

## Content rules

1. The readers are customers: managed service providers, cloud administrators, DevOps, FinOps,
   security and IT decision-makers. The site says what CloudLedger does for them, not how it is
   built: no source code, license, framework, test or CI content. The repository keeps its
   documentation and license.
2. Every claim must match the V1 [product contract](./PRODUCT_CONTRACT.md). Microsoft's findings,
   scores, forecasts and savings are named as Microsoft's. Missing data is unavailable, never zero.
3. Synchronization is scheduled or started by hand. Never write "real time" or "instant".
4. Security statements follow the table in
   [SECURITY_STANDARDS_MAPPING.md](./SECURITY_STANDARDS_MAPPING.md#what-the-website-may-say).
5. Names and numbers in illustrations are synthetic and labelled so. The screenshot comes from the
   public demo (`pnpm screenshots`), never from a real tenant.
6. No invented testimonials, customers, numbers, prices, contacts, dates or pages.

`tests/unit/public-claims.test.ts` and `tests/e2e/landing.spec.ts` check the parts of these rules
that can be checked automatically.

## Providers

Microsoft Azure is available. Amazon Web Services and Google Cloud are "Coming soon", without a
date, and are not presented as working. No other provider is mentioned.

**Logos.** The names are in plain text on purpose. As read on 2026-12-22, none of the three
companies lets others show its logo on a marketing site without a license or written permission:

- [Microsoft trademark guidelines](https://www.microsoft.com/en-us/legal/intellectualproperty/trademarks):
  the name may describe compatibility; logos need a license. The Azure icon set is for diagrams,
  training and documentation.
- [AWS trademark guidelines](https://aws.amazon.com/trademark-guidelines/): fair use is plain text only.
- [Google brand permissions](https://about.google/brand-resource-center/brand-terms/): logos need a request.

With written permission a logo can replace the neutral cloud symbol in `ConnectionLine`
(`src/features/landing/sections.tsx`). The footer carries the trademark notice and says that
CloudLedger is not affiliated with, sponsored by or endorsed by these companies.

## Motion

Illustrations move with CSS only. They stand still with "reduce motion", and the button under the
hero stops all of them (`data-motion` in `src/app/globals.css`). Scrolling is never changed.
