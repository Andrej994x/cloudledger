## Summary

<!-- What changes and why. Reference requirement or finding IDs. -->

## Tests

<!-- Commands run and results. Name anything not run and why. -->

## Documentation check

A change to a control must update the documents that describe it (A10-001: a limitation once
said CI had no axe scan after CI had one).

- [ ] CI, test or tooling changes: `docs/TESTING.md`, `docs/KNOWN_LIMITATIONS.md`
- [ ] Authentication, sessions, rate limits, CAPTCHA, headers: `docs/AUTH_FLOWS.md`, `docs/AUTH_HARDENING.md`, `docs/MFA_AND_SESSIONS.md`, `docs/SECURITY.md`
- [ ] Emails and notifications: `docs/EMAIL.md`
- [ ] Data kept, deleted or shown to others: `docs/PRIVACY.md`, `docs/DATABASE.md`
- [ ] New secret-key call site: the call-site table in `docs/SECURITY.md`
- [ ] Nothing above applies
