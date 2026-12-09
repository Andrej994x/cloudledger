import type { Metadata } from "next";
import { TERMS_VERSION } from "@/lib/legal";

export const metadata: Metadata = { title: "Privacy Policy" };

/** DRAFT — requires legal review before production (docs/LEGAL_REVIEW.md). */
export default function PrivacyPage() {
  return (
    <>
      <h1>Privacy Policy</h1>
      <p className="legal-meta">Version {TERMS_VERSION} · Draft</p>

      <h2>1. Controller</h2>
      <p>
        [Company legal name], [registered address], is responsible for personal data processed
        through CloudLedger. Contact: [privacy contact email address].
      </p>

      <h2>2. What we collect</h2>
      <ul>
        <li>
          <strong>Account data:</strong> your name, email address, and — if you continue with Google
          — the basic profile information Google shares with us (name and email).
        </li>
        <li>
          <strong>Workspace data:</strong> organizations, memberships, roles, invitations and your
          preferences.
        </li>
        <li>
          <strong>Cloud data:</strong> read-only information from the cloud accounts you connect
          (resources, costs, configuration and activity), plus the connection credentials, which are
          stored encrypted.
        </li>
        <li>
          <strong>Records of consent:</strong> the version of these documents you accepted and when.
        </li>
        <li>
          <strong>Technical data:</strong> session cookies required to keep you signed in, and
          security logs.
        </li>
      </ul>

      <h2>3. Why we use it</h2>
      <p>
        To provide and secure the service, send account emails (verification, password reset and
        invitations), and meet legal obligations. [Legal bases for each purpose to be confirmed.]
      </p>

      <h2>4. Sharing</h2>
      <p>
        We do not sell personal data. We use service providers to host the application and its
        database and to deliver email. [List of sub-processors and hosting regions to be completed.]
      </p>

      <h2>5. Retention</h2>
      <p>
        Workspace owners configure how long monitoring history is kept; older records are deleted
        automatically. [Account data retention after deletion to be defined.]
      </p>

      <h2>6. Your rights</h2>
      <p>
        Depending on where you live, you may have rights to access, correct, delete or export your
        personal data and to object to certain processing. Contact us to exercise them. [Supervisory
        authority details to be added.]
      </p>

      <h2>7. Cookies</h2>
      <p>
        CloudLedger uses only cookies that are strictly necessary for sign-in, security and your
        selected workspace. [Confirm before adding any analytics.]
      </p>

      <h2>8. Changes</h2>
      <p>We will notify you of material changes to this policy.</p>
    </>
  );
}
