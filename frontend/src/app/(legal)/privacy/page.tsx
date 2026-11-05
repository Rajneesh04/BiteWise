import type { Metadata } from "next";
import Link from "next/link";
import { ContactEmail } from "@/components/ContactEmail";

export const metadata: Metadata = {
  title: "Privacy",
  description: "What MenuGoblin collects when you sign in with Google or use it as a guest, where it is stored, who processes it and how to have it deleted.",
};

export default function PrivacyPage() {
  return (
    <>
      <h1>Privacy</h1>
      <p className="updated">Last updated 5 November 2026</p>

      <p>
        This policy explains what MenuGoblin collects, why, where it is kept and what you can ask us to do with it. MenuGoblin can be used as a guest or with a free
        account that you create by signing in with Google. There are no payments on MenuGoblin at the moment.
      </p>

      <h2>Signing in with Google</h2>
      <p>When you sign in with Google, Google shares these details with us:</p>
      <ul>
        <li>your name,</li>
        <li>your email address,</li>
        <li>your profile picture (a link to it), and</li>
        <li>your Google account ID, a number that identifies your account.</li>
      </ul>
      <p>
        We use them to create and recognise your MenuGoblin account, show who is signed in, and contact you about your account or feedback. We never see your Google
        password. The sign-in button is provided by Google, which processes the sign-in under its own privacy policy.
      </p>

      <h2>Cookies</h2>
      <p>MenuGoblin sets only the cookies it needs to work:</p>
      <ul>
        <li>
          <strong>mg_session</strong>: keeps you signed in (up to 30 days, or until you sign out).
        </li>
        <li>
          <strong>mg_guest</strong>: a random anonymous ID, so your free guest allowance and your guest week can be recognised without an account (up to about 13
          months). It contains nothing about you.
        </li>
        <li>
          <strong>mg_nonce</strong>: a short-lived random value that checks a Google sign-in was started on this site.
        </li>
      </ul>
      <p>
        If bot protection is switched on, Cloudflare Turnstile checks that requests to plan a week come from a person. Cloudflare processes information from your
        browser to do this, under Cloudflare&apos;s own privacy policy. We use no advertising or third-party tracking cookies.
      </p>

      <h2>What we store on our servers</h2>
      <p>To run MenuGoblin and keep the free limits fair, we store in our database:</p>
      <ul>
        <li>your account details (above), if you signed in;</li>
        <li>
          if you signed in, the dishes you save and your past weeks, kept in your account so you can open them again on any device (dishes saved in this browser
          before you signed in are moved into your account);
        </li>
        <li>the weekly plans you generate, together with the preferences used for them (pantry, diet, cuisines, allergies and foods to avoid, servings, cooking time, calorie and macro targets, meal slots) and any special requests you typed;</li>
        <li>usage counts: how many weeks, meal swaps, dish ideas and substitutions you have used, and when;</li>
        <li>product events: which pages and features are used (for example a page view, opening the grocery list or downloading a PDF), with the page path and the time;</li>
        <li>feedback you send us, including any contact details you add;</li>
        <li>a one-way hash of your IP address, used only to limit how many free guest weeks one network can create. We don&apos;t store the IP address itself in our database.</li>
      </ul>
      <p>
        The database is hosted by Render in its Singapore region, so your information is stored outside India. Our application logs record technical details of
        each request (route, status, timing and a random request ID). Our hosting provider may keep its own standard access logs, which can include IP addresses.
      </p>

      <h2>Stored in your browser</h2>
      <p>
        Your latest inputs, latest plan and grocery check marks are also kept in your browser&apos;s local storage, so the page loads quickly and works if you
        come back later. If you use MenuGoblin as a guest, the recipes you save are kept only there; once you sign in they are kept in your account instead.
        Clearing your browser&apos;s site data for MenuGoblin removes this copy.
      </p>

      <h2>The AI that writes recipes</h2>
      <p>
        Recipes are written by an AI model from Anthropic. When you plan a week, ask for dish ideas, swap a meal or ask for ingredient substitutes, we send Anthropic
        your preferences, any special request and, for swaps, the recipes involved. We don&apos;t send your name, email address or Google account ID. Anthropic
        processes this under its terms for business API customers, which may involve servers outside India. Please don&apos;t type personal details such as health
        records into the ingredient, avoid or special-request fields.
      </p>

      <h2>Analytics</h2>
      <p>
        We measure how MenuGoblin is used with our own first-party product events (above), stored in our own database. We don&apos;t use third-party analytics,
        advertising networks or trackers, and we don&apos;t sell or share your information for marketing.
      </p>

      <h2>How long we keep it</h2>
      <ul>
        <li>Account details, your plans and saved dishes: while your account exists. They are deleted within 30 days after you ask us to delete your account.</li>
        <li>Guest plans and usage counts: up to 13 months after your last visit, or until a guest week is moved into an account when you sign in.</li>
        <li>Product events, usage counts and feedback: up to 24 months, then deleted or made anonymous.</li>
        <li>Application logs: for the limited period our hosting provider keeps them.</li>
      </ul>

      <h2>Your choices and requests</h2>
      <p>
        You can ask to see the information we hold about you, correct it, or delete your account and its plans. Self-service deletion isn&apos;t available yet:
        send the request from the email address you sign in with, using the details on the <Link href="/contact">contact page</Link>. You can also use MenuGoblin as a
        guest without signing in, sign out at any time, delete single weeks in My plans, remove saved dishes, and clear MenuGoblin&apos;s cookies and site
        data in your browser.
      </p>

      <h2>Age</h2>
      <p>You must be 18 or older to use MenuGoblin, or use it with the involvement and permission of a parent or guardian. It is not directed at children.</p>

      <h2>Grievances</h2>
      <p>
        If you have a concern or complaint about how your information is handled, contact our grievance contact at <ContactEmail />. We aim to acknowledge it within
        48 hours and to resolve it within 30 days.
      </p>

      <h2>Changes</h2>
      <p>If this policy changes, we&apos;ll update this page and the date above.</p>
    </>
  );
}
