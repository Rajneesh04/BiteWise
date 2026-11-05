import type { Metadata } from "next";
import Link from "next/link";
import { ContactEmail } from "@/components/ContactEmail";

export const metadata: Metadata = { title: "Terms of use", description: "The terms for using MenuGoblin, as a guest or with a free account." };

// TODO(operator): set a postal address for notices before launch. Until then a clearly marked
// placeholder is shown in "Governing law and contact". src/lib/site.ts has no postal address.
const POSTAL_ADDRESS: string | null = null;

export default function TermsPage() {
  return (
    <>
      <h1>Terms of use</h1>
      <p className="updated">Last updated 4 November 2026</p>

      <p>By using MenuGoblin you agree to these terms. If you don&apos;t agree, please don&apos;t use the service.</p>

      <h2>The service</h2>
      <p>
        MenuGoblin generates meal plans, recipes, grocery lists and printable plans from the information you enter. You can use it as a guest, or sign in with Google
        to get a free account with more features and higher limits.
      </p>

      <h2>Accounts</h2>
      <ul>
        <li>An account is for one person. Sign in only with a Google account that is yours.</li>
        <li>You are responsible for activity under your account. Tell us if you think someone else has used it.</li>
        <li>You must be 18 or older, or use MenuGoblin with the involvement and permission of a parent or guardian.</li>
      </ul>

      <h2>Free usage limits</h2>
      <p>
        Guests and free accounts can generate a limited number of weeks, meal swaps, dish ideas and ingredient substitutes. The current limits are on the{" "}
        <Link href="/pricing">pricing page</Link> and in the app. We may change these limits, or which features need an account, at any time. Unused allowance
        doesn&apos;t carry over and has no cash value.
      </p>

      <h2>Fair use and abuse</h2>
      <ul>
        <li>The free guest week is one per visitor. Don&apos;t clear cookies, switch browsers or networks, or create extra accounts to get more free usage.</li>
        <li>Don&apos;t use automated tools to generate plans in bulk, or try to get around usage limits, rate limits or bot protection.</li>
        <li>Don&apos;t try to disrupt, overload or gain unauthorised access to the service or its providers.</li>
        <li>Don&apos;t submit unlawful or abusive content, or use the service to break the law.</li>
      </ul>
      <p>We may limit free usage per device or network, and refuse requests that look automated or abusive.</p>

      <h2>Not medical advice</h2>
      <p>
        MenuGoblin is not medical or dietetic advice. Nutrition values are estimates and allergy checks are not guaranteed. Please read the{" "}
        <Link href="/disclaimer">health disclaimer</Link> before relying on a plan. You are responsible for what you cook and eat.
      </p>

      <h2>Payments</h2>
      <p>
        MenuGoblin doesn&apos;t take payments at the moment. If paid packs are introduced, their price and terms will be shown before you buy, and nothing will be
        charged without your explicit purchase.
      </p>

      <h2>Your content</h2>
      <p>
        The plans and recipes you generate are yours to use for personal, non-commercial purposes. AI-written content may resemble recipes found elsewhere and is
        provided without any claim of originality. Feedback you send us can be used to improve MenuGoblin.
      </p>

      <h2>Availability</h2>
      <p>
        We try to keep MenuGoblin running, but it may be slow, interrupted or unavailable at times, for example during maintenance or when an AI provider is down. We
        may change, limit or stop the service, or any feature of it, at any time.
      </p>

      <h2>Ending your use</h2>
      <p>
        You can stop using MenuGoblin at any time and ask us to delete your account through the <Link href="/contact">contact page</Link>. We may suspend or close an
        account, or block access, if these terms are broken or to protect the service and its users.
      </p>

      <h2>No warranty</h2>
      <p>
        MenuGoblin is provided &quot;as is&quot; and &quot;as available&quot;, without warranties of any kind, including accuracy, fitness for a particular purpose
        or uninterrupted availability.
      </p>

      <h2>Limitation of liability</h2>
      <p>
        To the extent the law allows, we are not liable for any indirect or consequential loss, or for any loss arising from your use of plans, recipes or
        nutrition information. Nothing in these terms limits liability that cannot be limited by law.
      </p>

      <h2>Privacy</h2>
      <p>
        See the <Link href="/privacy">privacy policy</Link> for what we collect, where it is stored and how to have it deleted.
      </p>

      <h2>Governing law and contact</h2>
      <p>These terms are governed by the laws of India, and the courts of India have jurisdiction over any dispute about them.</p>
      <p>
        We may update these terms; the date above shows the latest version. Questions and notices: <ContactEmail />.
      </p>
      <p data-testid="postal-address">
        Postal address: {POSTAL_ADDRESS ?? <span className="rounded-sm bg-ochre-wash px-1 text-ochre-ink">[placeholder: postal address to be added]</span>}
      </p>
    </>
  );
}
