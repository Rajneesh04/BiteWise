import { connection } from "next/server";
import { Suspense } from "react";

async function Email() {
  await connection();
  const email = process.env.BITEWISE_CONTACT_EMAIL?.trim();
  if (!email) return <>the contact details on this website</>;
  return <a href={`mailto:${email}`}>{email}</a>;
}

/** The operator's contact address, read at request time from BITEWISE_CONTACT_EMAIL. */
export function ContactEmail() {
  return (
    <Suspense fallback={<span>our contact address</span>}>
      <Email />
    </Suspense>
  );
}
