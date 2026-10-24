import type { Metadata } from "next";
import Link from "next/link";
import { ContactEmail } from "@/components/ContactEmail";

export const metadata: Metadata = { title: "Terms of use", description: "The terms for using BiteWise." };

export default function TermsPage() {
  return (
    <>
      <h1>Terms of use</h1>
      <p className="updated">Last updated 25 October 2026</p>

      <p>By using BiteWise you agree to these terms. If you don&apos;t agree, please don&apos;t use the service.</p>

      <h2>The service</h2>
      <p>
        BiteWise generates meal plans, recipes, grocery lists and printable plans from the information you enter. It is free to use and needs no account. We may
        change, limit or stop the service at any time, including by limiting how many plans can be generated per hour or per day.
      </p>

      <h2>Health and safety</h2>
      <p>
        BiteWise is not medical or dietetic advice. Nutrition values are estimates and allergy checks are not guaranteed. Please read the{" "}
        <Link href="/disclaimer">health disclaimer</Link> before relying on a plan. You are responsible for what you cook and eat.
      </p>

      <h2>Fair use</h2>
      <ul>
        <li>Don&apos;t use automated tools to generate plans in bulk, or try to get around rate limits or bot protection.</li>
        <li>Don&apos;t try to disrupt, overload or gain unauthorised access to the service or its providers.</li>
        <li>Don&apos;t submit unlawful or abusive content, or use the service to break the law.</li>
      </ul>

      <h2>Your content</h2>
      <p>
        The plans and recipes you generate are yours to use for personal, non-commercial purposes. AI-written content may resemble recipes found elsewhere and is
        provided without any claim of originality.
      </p>

      <h2>No warranty</h2>
      <p>
        BiteWise is provided &quot;as is&quot; and &quot;as available&quot;, without warranties of any kind, including accuracy, fitness for a particular purpose
        or uninterrupted availability.
      </p>

      <h2>Limitation of liability</h2>
      <p>
        To the extent the law allows, we are not liable for any indirect or consequential loss, or for any loss arising from your use of plans, recipes or
        nutrition information. Nothing in these terms limits liability that cannot be limited by law.
      </p>

      <h2>Privacy</h2>
      <p>
        See the <Link href="/privacy">privacy policy</Link> for what happens to the information you enter.
      </p>

      <h2>Changes and contact</h2>
      <p>
        We may update these terms; the date above shows the latest version. Questions: <ContactEmail />.
      </p>
    </>
  );
}
