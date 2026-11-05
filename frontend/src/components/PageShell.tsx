import Link from "next/link";
import type { ReactNode } from "react";
import { FeedbackButton } from "./FeedbackButton";
import { LegalFooter } from "./LegalFooter";

// Same looks as btnPrimary / btnSecondary in controls.tsx. Those live in a client module, so a
// server component importing them would get a client reference instead of the string.
export const linkPrimary =
  "inline-flex items-center justify-center gap-2 rounded-md bg-terracotta-deep px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#9a3f1f]";
export const linkSecondary =
  "inline-flex items-center justify-center gap-2 rounded-md border border-line-strong bg-surface px-3.5 py-2 text-sm font-semibold text-ink transition-colors hover:border-ink";

/** Header, content column and footer shared by the legal, pricing and contact pages. */
export function PageShell({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex h-14 items-center justify-between gap-3 border-b border-line bg-canvas px-4 sm:px-6">
        <Link href="/" className="display text-[1.7rem] leading-none text-ink">
          MenuGoblin
        </Link>
        <Link href="/" className="text-[13px] font-semibold text-terracotta-deep underline-offset-2 hover:underline">
          Plan a week
        </Link>
      </header>
      <main className={`mx-auto w-full flex-1 px-4 pb-28 pt-10 sm:px-6 lg:pb-16 ${wide ? "max-w-4xl" : "max-w-2xl"}`}>{children}</main>
      <LegalFooter />
      <FeedbackButton />
    </div>
  );
}
