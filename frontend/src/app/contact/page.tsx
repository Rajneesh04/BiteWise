import type { Metadata } from "next";
import Link from "next/link";
import { ContactEmail } from "@/components/ContactEmail";
import { FeedbackLink } from "@/components/FeedbackButton";
import { PageShell, linkSecondary } from "@/components/PageShell";

export const metadata: Metadata = {
  title: "Contact",
  description: "How to reach MenuGoblin: email, feedback, account deletion and privacy requests.",
};

export default function ContactPage() {
  return (
    <PageShell>
      <article className="legal">
        <h1>Contact</h1>
        <p className="updated">Last updated 4 November 2026</p>

        <p>
          The best way to reach us is <ContactEmail />.
        </p>

        <h2>Feedback and bug reports</h2>
        <p>
          Found a bug, got a dish that looked wrong, or have an idea? The Feedback button on every page sends it straight to us. Add your email if you&apos;d like a
          reply.
        </p>
        <div className="mt-4">
          <FeedbackLink className={linkSecondary} testId="contact-feedback">
            Send feedback
          </FeedbackLink>
        </div>

        <h2>Response time</h2>
        <p>We usually reply within three working days. Privacy complaints are acknowledged within 48 hours and resolved within 30 days.</p>

        <h2>Deleting your account</h2>
        <p>
          Self-service deletion isn&apos;t available yet. To delete your account and the plans saved with it, send a request to{" "}
          <ContactEmail fallback="us with the Feedback form (category Other)" />, including the email address you sign in with. We may ask you to confirm the
          request from that address. We&apos;ll confirm once it&apos;s done, within 30 days. The same goes for a copy of your data or a correction.
        </p>
        <p>
          Guest plans aren&apos;t linked to a name or email. To remove them, clear MenuGoblin&apos;s cookies and site data in your browser; the server copy is deleted
          as described in the <Link href="/privacy">privacy policy</Link>.
        </p>

        <h2>Payments</h2>
        <p>MenuGoblin doesn&apos;t take payments, so there is nothing to refund or cancel.</p>
      </article>
    </PageShell>
  );
}
