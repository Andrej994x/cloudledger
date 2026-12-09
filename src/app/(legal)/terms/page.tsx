import type { Metadata } from "next";
import { TERMS_VERSION } from "@/lib/legal";

export const metadata: Metadata = { title: "Terms of Service" };

/** DRAFT — requires legal review before production (docs/LEGAL_REVIEW.md). */
export default function TermsPage() {
  return (
    <>
      <h1>Terms of Service</h1>
      <p className="legal-meta">Version {TERMS_VERSION} · Draft</p>

      <h2>1. Who we are</h2>
      <p>
        CloudLedger is provided by [Company legal name], [registered address] (&ldquo;we&rdquo;,
        &ldquo;us&rdquo;). These terms govern your use of the CloudLedger application and website.
        By creating an account, or by continuing with a third-party sign-in such as Google, you
        agree to these terms and to our Privacy Policy.
      </p>

      <h2>2. The service</h2>
      <p>
        CloudLedger gives you a read-only view of cloud environments you connect: inventory, costs,
        security posture, monitoring and change history. CloudLedger only reads information from
        your cloud providers. It never creates, changes or deletes resources in your cloud accounts.
      </p>

      <h2>3. Your account</h2>
      <ul>
        <li>You must provide accurate information and keep your sign-in details secure.</li>
        <li>You are responsible for activity under your account and in workspaces you own.</li>
        <li>
          Workspace owners and administrators decide who is invited and which role and client access
          each member receives.
        </li>
      </ul>

      <h2>4. Cloud credentials you connect</h2>
      <p>
        You may connect only cloud accounts you are authorized to access, using credentials with
        read-only permissions. Credentials are stored encrypted and are used only to read data for
        your workspace.
      </p>

      <h2>5. Acceptable use</h2>
      <p>
        You must not misuse the service, attempt to access data of other workspaces, interfere with
        its operation or use it in breach of applicable law.
      </p>

      <h2>6. Availability and changes</h2>
      <p>
        The service is provided [&ldquo;as is&rdquo; during the preview period]. We may change or
        discontinue features and will give notice of material changes to these terms. [Service level
        commitments, if any, to be defined.]
      </p>

      <h2>7. Fees</h2>
      <p>[Pricing and payment terms to be defined before paid plans are offered.]</p>

      <h2>8. Liability</h2>
      <p>[Limitation of liability and indemnity clauses to be provided by legal counsel.]</p>

      <h2>9. Termination</h2>
      <p>
        You may stop using CloudLedger at any time. We may suspend accounts that breach these terms.
        [Data export and deletion timelines on termination to be defined.]
      </p>

      <h2>10. Governing law and contact</h2>
      <p>
        These terms are governed by the laws of [jurisdiction]. Questions: [contact email address].
      </p>
    </>
  );
}
