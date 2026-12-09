# Legal content requiring approval before production

The registration flow records consent to the Terms of Service and Privacy Policy, but the
documents themselves are **drafts written by the engineering team**. They must be reviewed and
completed by qualified legal counsel before CloudLedger is offered publicly.

## Draft documents

| Document         | Route      | Source                             | Status                         |
| ---------------- | ---------- | ---------------------------------- | ------------------------------ |
| Terms of Service | `/terms`   | `src/app/(legal)/terms/page.tsx`   | Draft — pending legal approval |
| Privacy Policy   | `/privacy` | `src/app/(legal)/privacy/page.tsx` | Draft — pending legal approval |

Both pages show a "Draft — pending legal approval" banner and are excluded from indexing
(`robots: noindex, nofollow`) and from the sitemap.

## Placeholders to complete

- Company legal name, registered address and jurisdiction / governing law.
- Contact and privacy contact email addresses; supervisory authority details.
- Service availability wording and any service-level commitments.
- Fees and payment terms (before paid plans exist).
- Limitation of liability, warranties and indemnity.
- Data export and deletion timelines on termination; account data retention after deletion.
- Legal bases per processing purpose (GDPR Art. 6) and any data processing agreement for
  customers who act as controllers of their own cloud data.
- Sub-processors (application hosting, database, transactional email) and hosting regions.
- Cookie statement — confirm only strictly necessary cookies are used before any analytics.

## Consent records

- **Version:** `TERMS_VERSION` in `src/lib/legal.ts` (currently `2026-12-09`). Bump it when the
  approved documents change materially; the stored version shows which text each user accepted.
- **Email registration:** a required, unchecked checkbox. The version is sent as sign-up
  metadata and recorded by the `handle_new_user` trigger in `private.terms_acceptances`
  (method `signup_checkbox`).
- **Google:** "By continuing with Google, you agree to…" is shown next to the button; the
  callback records acceptance through `public.accept_terms` (method `google`) after the code
  exchange. Counsel should confirm that this notice-based consent is sufficient for the target
  markets.
- `private.terms_acceptances` is not exposed through the Data API; only the service role can
  read it.

## Not yet implemented (decide before production)

- Re-acceptance prompt when `TERMS_VERSION` changes for existing users.
- Accounts created before this feature have no acceptance record.
- Branded, legally reviewed email templates (verification, password reset, invitations).
