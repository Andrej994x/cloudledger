# Security standards mapping

Which security practices of CloudLedger relate to well-known standards, what evidence exists,
and what may be said about it in public. Written on 2026-12-22 for the public Security & Trust
page (`/security`).

**This is a self-made mapping, not an audit.** CloudLedger holds no certification or attestation,
no independent party has assessed it, and nothing here states compliance with a standard. The
ISO texts are sold by ISO and were not available for this work: the ISO columns name control
_topics_, and exact clause numbers and wording must be checked against purchased copies before
any formal use. No new tests were run for this document; it points to existing controls and
their automated tests ([SECURITY.md](./SECURITY.md)).

Editions used: ISO/IEC 27001:2022, [ISO/IEC 27017:2026](https://www.iso.org/standard/27017)
(replaces 2015), [ISO/IEC 27018:2025](https://www.iso.org/standard/27018) (replaces 2019),
[OWASP ASVS 5.0.0](https://github.com/OWASP/ASVS), Regulation (EU) 2016/679 (GDPR).

## Status words

| Word               | Meaning                                                                           |
| ------------------ | --------------------------------------------------------------------------------- |
| Evidenced          | Implemented, and automated tests or database checks fail if it is removed         |
| Implemented        | In the code or configuration; not proven by a dedicated test, or only partly      |
| Depends on hosting | The software supports it, but the future production environment has to provide it |
| Organizational     | Needs a policy, a contract or a working procedure; software alone cannot meet it  |
| Not assessed       | Nobody has looked at it for this mapping                                          |

## Controls and evidence

| Practice                                 | Status             | Evidence                                                                                                              | ISO/IEC 27001, 27017, 27018 topics                    | OWASP ASVS 5.0                              | GDPR principle          |
| ---------------------------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------- | ----------------------- |
| Read-only access to Azure                | Evidenced          | `ArmTransport.assertReadOnly`; `tests/unit/azure-transport.test.ts`                                                   | Access restriction, use of cloud services             | V8 Authorization, V15 Secure Coding         | Art. 5(1)(c), 25        |
| Least privilege in the tenant            | Evidenced          | Reader only, Cost Management Reader optional; `src/lib/domain/azure-roles.ts`, `tests/unit/azure-probes.test.ts`      | Access rights, privileged access                      | V8 Authorization                            | Art. 5(1)(c), 25        |
| Tenant isolation in the database         | Evidenced          | RLS on every public table; `tests/integration/rls.test.ts`, `tests/integration/authorization-matrix-r3.test.ts`       | Access restriction, segregation of cloud customers    | V8 Authorization                            | Art. 5(1)(f), 32        |
| Roles and access per client              | Evidenced          | `private.role_permissions`; `tests/integration/permissions.test.ts`, `tests/integration/scopes.test.ts`               | Access control, access rights                         | V8 Authorization                            | Art. 25, 32             |
| Encrypted cloud credentials              | Evidenced          | AES-256-GCM, key versions; `tests/unit/encryption.test.ts`, `tests/integration/credential-lifecycle.test.ts`          | Use of cryptography, authentication information       | V11 Cryptography, V13 Configuration         | Art. 32                 |
| Secrets kept out of logs and errors      | Evidenced          | `tests/integration/error-redaction.test.ts`, `tests/unit/safe-errors.test.ts`                                         | Data leakage prevention, logging                      | V14 Data Protection, V16 Security Logging   | Art. 5(1)(f), 32        |
| Two-step verification                    | Evidenced          | Required in every permission check; `tests/integration/mfa-enforcement.test.ts`                                       | Secure authentication                                 | V6 Authentication                           | Art. 32                 |
| Sessions: list, end, seven-day limit     | Evidenced          | `tests/integration/session-termination-r3.test.ts`, `tests/unit/session-max-age.test.ts`                              | Secure authentication                                 | V7 Session Management                       | Art. 32                 |
| Pause after wrong passwords or codes     | Depends on hosting | `tests/integration/auth-hardening.test.ts`; needs Auth Hooks in the hosted project                                    | Secure authentication                                 | V6 Authentication                           | Art. 32                 |
| Audit history                            | Evidenced          | Append-only for clients; `supabase/tests/database/001_security_invariants.test.sql`, `tests/e2e/report-audit.spec.ts` | Logging, monitoring of cloud services                 | V16 Security Logging                        | Art. 5(2)               |
| Browser protections                      | Evidenced          | Nonce CSP, HSTS, framing and referrer rules; `tests/unit/security-headers.test.ts`                                    | Application security requirements                     | V3 Web Frontend Security                    | Art. 32                 |
| Input validation, safe CSV export        | Evidenced          | Zod schemas; `tests/unit/validation.test.ts`, `tests/unit/domain/config-csv.test.ts`                                  | Secure coding                                         | V1 Encoding and Sanitization, V2 Validation | Art. 5(1)(d)            |
| Data reduction and retention             | Implemented        | `apply_retention()`; `tests/integration/org-admin.test.ts`; [PRIVACY.md](./PRIVACY.md)                                | Information deletion, limits on personal data         | V14 Data Protection                         | Art. 5(1)(c), 5(1)(e)   |
| Account deletion                         | Evidenced          | `tests/integration/account-deletion-r7.test.ts`                                                                       | Information deletion                                  | V14 Data Protection                         | Art. 17                 |
| Changes checked before release           | Implemented        | Types, lint, unit, integration and browser tests, secret scan and dependency audit in CI                              | Secure development, security testing, vulnerabilities | V15 Secure Coding and Architecture          | Art. 25, 32             |
| Encryption in transit                    | Depends on hosting | HSTS and `Secure` cookies are ready; certificates and TLS settings belong to the host                                 | Networks security, use of cryptography                | V12 Secure Communication                    | Art. 32                 |
| Encryption at rest of the whole database | Depends on hosting | Only cloud credentials are encrypted by the application                                                               | Use of cryptography                                   | V14 Data Protection                         | Art. 32                 |
| Backup and restore                       | Depends on hosting | No production environment exists                                                                                      | Information backup, readiness for continuity          | Outside its scope                           | Art. 32(1)(b), 32(1)(c) |

## Organizational or not assessed

These need decisions, contracts or procedures and cannot be claimed today:

- An information security management system: scope, risk assessment, policies, internal audit and
  management review (the core of ISO/IEC 27001). **Organizational, does not exist.**
- Incident handling and notification of personal data breaches (GDPR Art. 33 and 34), and a public
  contact for vulnerability reports. **Organizational, no public contact exists.**
- Legal bases, records of processing, processor agreements, sub-processors, hosting region and
  international transfers (GDPR Art. 6, 28, 30, 44 and following). **Organizational;** the privacy
  policy and terms are drafts ([LEGAL_REVIEW.md](./LEGAL_REVIEW.md)).
- The split of duties between cloud customer and provider (ISO/IEC 27017), and the duties of a
  processor of personal data in a public cloud (ISO/IEC 27018). **Organizational.**
- Staff, supplier and physical security. **Organizational.**
- An independent penetration test or code audit. **Not done.**
- A verification of every ASVS requirement at a chosen level. **Not assessed:** only the chapters
  above were related to existing controls. File handling (V5), tokens (V9) and OAuth (V10) were not
  mapped here, although the sign-in and consent flows have their own tests.

## What the website may say

| Statement                                                                          | Allowed | Why                                                  |
| ---------------------------------------------------------------------------------- | ------- | ---------------------------------------------------- |
| "CloudLedger cannot create, change or delete a cloud resource"                     | Yes     | Enforced before each request, and by the Reader role |
| "Cloud credentials are encrypted with AES-256-GCM"                                 | Yes     | Evidenced                                            |
| "The database checks organization, role and client on every request"               | Yes     | Evidenced                                            |
| "Real cloud data needs two-step verification"                                      | Yes     | Evidenced                                            |
| "The practices follow recognized principles such as least privilege"               | Yes     | Names principles, not a standard                     |
| "Secure by design" beside the concrete practices                                   | Yes     | Describes the approach, promises no outcome          |
| "A session ends after seven days at the latest"                                    | Yes     | Enforced by the database on every plan               |
| "Repeated wrong passwords pause the account"                                       | Not yet | Depends on the plan of the hosted project            |
| "All data is encrypted at rest", "backed up", "hosted in the EU"                   | Not yet | Depends on hosting that does not exist               |
| "ISO 27001 certified", "SOC 2", "GDPR compliant", "meets OWASP ASVS", a badge/seal | No      | No certificate, attestation or complete assessment   |
| "Guaranteed", "unhackable", "bank-grade", "enterprise-grade security"              | No      | Cannot be demonstrated                               |

Review this page, `/security` and the FAQ together whenever one of the controls changes.
