import { Check, Lock } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { FeedbackLink } from "@/components/FeedbackButton";
import { PageShell, linkPrimary, linkSecondary } from "@/components/PageShell";
import { ALWAYS_FREE, PLAN_ROWS, RESET_NOTE, type Cell } from "./plans";

export const metadata: Metadata = {
  title: "Pricing",
  description: "MenuGoblin is free. Plan a fully customised week as a guest, or sign in with Google for four weeks a month, calories and macros, and PDF export.",
};

function CellText({ cell }: { cell: Cell }) {
  return (
    <span className={`inline-flex items-start gap-1.5 ${cell.included ? "text-ink" : "text-stone"}`}>
      {cell.included ? <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-sage" /> : <Lock aria-hidden className="mt-0.5 size-3.5 shrink-0 text-stone" />}
      <span>{cell.text}</span>
    </span>
  );
}

export default function PricingPage() {
  return (
    <PageShell wide>
      <h1 className="display text-[2.8rem] leading-[1.05] text-ink">Pricing</h1>
      <p className="mt-3 max-w-prose text-[15px] leading-relaxed text-ink">
        MenuGoblin is free. Plan a full week as a guest with no sign-in, with your own targets, cuisines and requests. Sign in with Google for a free account with more weeks, calories and macros, and PDF and export.
      </p>

      <div className="mt-8 grid gap-3 sm:grid-cols-2">
        <section aria-labelledby="tier-guest" className="rounded-lg border border-line bg-surface p-5">
          <h2 id="tier-guest" className="display text-[1.6rem] text-ink">
            Guest
          </h2>
          <p className="num mt-1 text-[13px] text-stone">Free · no sign-in</p>
          <p className="mt-3 text-[14px] leading-relaxed text-ink">One full week with every customisation, plus a few swaps, dish ideas and ingredient substitutes. Calories and macros stay hidden until you sign in.</p>
          <Link href="/" className={`${linkSecondary} mt-4`}>
            Plan a week
          </Link>
        </section>
        <section aria-labelledby="tier-member" className="rounded-lg border border-terracotta/40 bg-surface p-5">
          <h2 id="tier-member" className="display text-[1.6rem] text-ink">
            Free account
          </h2>
          <p className="num mt-1 text-[13px] text-stone">Free · sign in with Google</p>
          <p className="mt-3 text-[14px] leading-relaxed text-ink">Four weeks every 30 days, calories and macros for every meal and day, higher daily limits, PDF download, export and import.</p>
          <Link href="/" className={`${linkPrimary} mt-4`}>
            Sign in on the planner
          </Link>
        </section>
      </div>

      <div className="mt-10 overflow-x-auto rounded-lg border border-line bg-surface" tabIndex={0} role="region" aria-label="Guest and free account comparison">
        <table className="w-full border-collapse text-left text-[13px] sm:text-[14px]" data-testid="pricing-table">
          <caption className="sr-only">What a guest and a free account can do</caption>
          <thead>
            <tr className="border-b border-line text-[12px] uppercase tracking-wide text-stone">
              <th scope="col" className="px-3 py-3 font-semibold sm:px-4">
                Feature
              </th>
              <th scope="col" className="w-[31%] px-3 py-3 font-semibold sm:px-4">
                Guest
              </th>
              <th scope="col" className="w-[31%] px-3 py-3 font-semibold sm:px-4">
                Free account
              </th>
            </tr>
          </thead>
          <tbody>
            {PLAN_ROWS.map((r) => (
              <tr key={r.feature} className="border-b border-line last:border-b-0 align-top">
                <th scope="row" className="px-3 py-3 font-medium text-ink sm:px-4">
                  {r.feature}
                  {r.note && <span className="mt-0.5 block text-[12px] font-normal text-stone">{r.note}</span>}
                </th>
                <td className="px-3 py-3 sm:px-4">
                  <CellText cell={r.guest} />
                </td>
                <td className="px-3 py-3 sm:px-4">
                  <CellText cell={r.member} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-[12px] leading-relaxed text-stone">
        {RESET_NOTE} Limits may change; the app always shows what you have left.
      </p>

      <section aria-labelledby="always-free" className="mt-10">
        <h2 id="always-free" className="display text-[1.6rem] text-ink">
          Always free for everyone
        </h2>
        <p className="mt-2 text-[14px] leading-relaxed text-ink">Safety and the basics are never behind a sign-in:</p>
        <ul className="mt-3 flex flex-wrap gap-2">
          {ALWAYS_FREE.map((f) => (
            <li key={f} className="rounded-full border border-line-strong bg-surface px-3 py-1 text-[13px] text-ink">
              {f}
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="paid-packs" className="mt-10 rounded-lg border border-line bg-terracotta-wash/50 p-5 sm:p-6">
        <h2 id="paid-packs" className="display text-[1.6rem] text-ink">
          Paid packs are coming: tell us what you&apos;d pay
        </h2>
        <p className="mt-2 max-w-prose text-[14px] leading-relaxed text-ink">
          We&apos;re thinking about optional packs for people who plan more often than the free account allows. Nothing is for sale yet and no prices are set. What
          would be worth paying for, and how much?
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <FeedbackLink className={linkPrimary} testId="pricing-feedback">
            Share what you&apos;d pay
          </FeedbackLink>
          <Link href="/contact" className="text-[13px] font-semibold text-ink underline underline-offset-2">
            Or contact us
          </Link>
        </div>
      </section>
    </PageShell>
  );
}
