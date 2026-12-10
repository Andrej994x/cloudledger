/**
 * Version of the Terms of Service and Privacy Policy that users must accept before using the
 * product. The database holds the authoritative copy (`private.current_terms_version()`), and
 * tests/unit/legal-version.test.ts keeps the two equal: bump both (a date, through a new
 * migration) when either document changes materially. Every user is then asked to accept the
 * new version on /accept-terms (private.terms_acceptances). The documents are drafts pending
 * legal approval: see docs/LEGAL_REVIEW.md.
 */
export const TERMS_VERSION = "2026-12-09";
export const TERMS_PATH = "/terms";
export const PRIVACY_PATH = "/privacy";
