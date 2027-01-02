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
- **Condition for releasing Microsoft Graph** (implemented 2026-12-25, not released): the directory data of
  a customer's whole tenant. Categories of people and data, legal basis, who informs the people
  concerned, retention (30 days after Microsoft stops returning an object or the connection is
  disconnected), and the matching terms in the data processing agreement. Technical facts:
  [PRIVACY.md](./PRIVACY.md#microsoft-graph).
- Cookie statement — confirm only strictly necessary cookies are used before any analytics.

## Consent records

- **Version:** `private.current_terms_version()` in the database (currently `2026-12-09`),
  mirrored by `TERMS_VERSION` in `src/lib/legal.ts`; a unit test keeps them equal. When the
  approved documents change materially, bump both through a new migration. Every user is then
  asked to accept the new version, because an earlier acceptance no longer counts. The stored
  version shows which text each user accepted.
- **Email registration:** a required, unchecked checkbox. The form sends the version as sign-up
  metadata. The `handle_new_user` trigger records it in `private.terms_acceptances` (method
  `signup_metadata`) only when it is exactly the current version. The method name says what the
  record is: the version the sign-up request asserted. A missing, malformed, obsolete or future
  version records nothing, and the user is asked on the acceptance screen instead.
- **Acceptance screen (`/accept-terms`):** for Google accounts, accounts without a record and
  existing accounts after a version change. It has an unchecked box and links to both documents.
  `public.accept_terms(version)` records method `terms_screen` for the signed-in user, current
  version only. Repeating it keeps the original record and time. The Google button only says
  that new users will be asked to accept the documents; nothing is recorded from the Google
  callback.
- **Enforcement:** no product page, organization data or new membership without the current
  acceptance, enforced in the database (`private.terms_accepted()` in the RLS gate, and a
  membership trigger). Account settings and account deletion stay available.
- **Historical records:** acceptances recorded before R2 keep their methods `signup_checkbox`
  and `google`. A `google` record was written by the callback from a URL parameter. Since
  version `2026-12-09` is still current, those records still count. Counsel should confirm that
  this is acceptable, or the version can be bumped so that everyone accepts again on the screen.
- `private.terms_acceptances` is not exposed through the Data API; only the service role can
  read it.

## Not yet implemented (decide before production)

- Branded, legally reviewed email templates (verification, password reset, invitations).
