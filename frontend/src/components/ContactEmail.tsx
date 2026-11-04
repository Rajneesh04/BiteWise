import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";

const DEFAULT_FALLBACK = "the Feedback form on this site";

async function Email({ fallback }: { fallback: ReactNode }) {
  await connection();
  const email = process.env.BITEWISE_CONTACT_EMAIL?.trim();
  if (!email) return <>{fallback}</>;
  return (
    <a href={`mailto:${email}`} data-testid="contact-email">
      {email}
    </a>
  );
}

/**
 * The operator's contact address, read at request time from BITEWISE_CONTACT_EMAIL. Without it,
 * points to the Feedback form (always on the page) rather than to contact details that don't exist.
 */
export function ContactEmail({ fallback = DEFAULT_FALLBACK }: { fallback?: ReactNode }) {
  return (
    <Suspense fallback={<span>{fallback}</span>}>
      <Email fallback={fallback} />
    </Suspense>
  );
}
