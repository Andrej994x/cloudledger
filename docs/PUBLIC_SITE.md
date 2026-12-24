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
5. Names and numbers in illustrations are synthetic and labelled so. Screenshots (README, social
   media) come from the public demo (`pnpm screenshots`), never from a real tenant.
6. No invented testimonials, customers, numbers, prices, contacts, dates or pages.

`tests/unit/public-claims.test.ts` and `tests/e2e/landing.spec.ts` check the parts of these rules
that can be checked automatically.

## Providers

Microsoft Azure is "Available now". Amazon Web Services and Google Cloud are "Planned", with the
sentence that they cannot be connected today, without a date. No other provider is mentioned.

**Logos.** The page shows the official logo of each provider by decision of the owner (2026-12-24).
The files in `public/providers` are unchanged in shape and color, stand on a white tile, apart from
the CloudLedger brand, and only identify the platform. Sources, read on 2026-12-24:

| File               | Source                                                    |
| ------------------ | --------------------------------------------------------- |
| `azure.svg`        | Azure mark on azure.microsoft.com                         |
| `aws.svg`          | Logo in the header of aws.amazon.com                      |
| `google-cloud.png` | Google Cloud mark on cloud.google.com (`www.gstatic.com`) |

> **Open before production:** all three companies ask for a license or written permission before
> another company shows their logo on a marketing site; the plain name is always allowed. The owner
> obtains the permissions, or the logos are removed (`logo` in
> `src/features/landing/sections.tsx`) and the names stay.

- [Microsoft trademark guidelines](https://www.microsoft.com/en-us/legal/intellectualproperty/trademarks):
  logos need a license; the Azure icon set is for diagrams, training and documentation.
- [AWS trademark guidelines](https://aws.amazon.com/trademark-guidelines/): fair use is plain text only.
- [Google brand permissions](https://about.google/brand-resource-center/brand-terms/): logos need a request.

The footer carries the trademark notice and says that CloudLedger is not affiliated with, sponsored
by or endorsed by these companies.

## Contact form

"Contact us" (`/#contact`) sends the visitor's address and message by email to the owner. What it
needs, how it is protected and what is missing for production: [EMAIL.md](./EMAIL.md#contact-form).
The recipient's address appears nowhere on the site or in the repository. When nothing can deliver
a message, the page says that the form is not available instead of showing a form that fails.

## Motion

Illustrations move with CSS only and stand still with "reduce motion". A control that stops all of
them (`data-motion` in `src/app/globals.css`) stays in the hero for the keyboard and for screen
readers. It is not visible on the page (owner decision, 2026-12-24) and appears when it gets the
focus, like the skip link. Scrolling is never changed.

> Known limit: WCAG 2.2.2 asks for a way to pause movement that lasts longer than five seconds.
> People who use a mouse or touch and have not turned on "reduce motion" no longer see one.
