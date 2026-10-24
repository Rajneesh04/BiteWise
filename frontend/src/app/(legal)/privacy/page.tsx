import type { Metadata } from "next";
import { ContactEmail } from "@/components/ContactEmail";

export const metadata: Metadata = { title: "Privacy", description: "What BiteWise stores, what it sends to its AI provider, and what it never collects." };

export default function PrivacyPage() {
  return (
    <>
      <h1>Privacy</h1>
      <p className="updated">Last updated 25 October 2026</p>

      <p>
        BiteWise has no accounts, no sign-in and no payments. This page explains what happens to the information you enter.
      </p>

      <h2>Stored in your browser</h2>
      <p>
        Your inputs (pantry, diet, cuisines, allergies and foods to avoid, servings, cooking time, calorie and macro targets, meal slots), your latest weekly plan or
        dish ideas, saved recipes and grocery check marks are kept in your browser&apos;s local storage on this device. They are not sent to us for storage. Clearing
        your browser&apos;s site data for BiteWise removes them. You can export a plan as a file and import it on another device.
      </p>

      <h2>Sent to generate a menu</h2>
      <p>
        When you plan a week, ask for dish ideas, swap a dish or ask for ingredient substitutes, the inputs above (and, for swaps, the recipes involved) are sent to
        our server. To write recipes, our server sends them to a third-party AI model provider, which processes them under its own terms for API customers. Please
        don&apos;t type personal details such as your name or health records into the ingredient or avoid fields.
      </p>
      <p>Our server does not keep your plans or inputs after it has answered. We have no database of users or menus.</p>

      <h2>Logs and abuse protection</h2>
      <p>
        Our application logs record technical details of each request (route, status, timing and a random request ID) to keep the service running. To limit how
        many menus one visitor can generate, your IP address is held in memory for up to one hour and is not written to our application logs. Our hosting provider
        may keep its own standard access logs, which can include IP addresses.
      </p>
      <p>
        If bot protection is switched on, Cloudflare Turnstile checks that requests to plan a week come from a person. Cloudflare processes information from your
        browser to do this, under Cloudflare&apos;s own privacy policy.
      </p>

      <h2>What we don&apos;t do</h2>
      <ul>
        <li>No advertising, tracking or analytics cookies. BiteWise itself sets no cookies.</li>
        <li>No selling or sharing of your information for marketing.</li>
        <li>Fonts are served from our own server, not loaded from third-party font services.</li>
      </ul>

      <h2>Children</h2>
      <p>BiteWise is meant for adults planning meals. It is not directed at children.</p>

      <h2>Questions and requests</h2>
      <p>
        Because we don&apos;t store your plans or link requests to a person, there is usually nothing on our side to access or delete. For any privacy question,
        contact <ContactEmail />.
      </p>

      <h2>Changes</h2>
      <p>If this policy changes, we&apos;ll update this page and the date above.</p>
    </>
  );
}
