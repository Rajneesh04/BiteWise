"use client";

import { useEffect, useState } from "react";

const WEEK_MESSAGES = [
  "Splitting your daily macros across each meal",
  "Choosing seven days of dishes",
  "Writing the recipes",
  "Weighing every ingredient in grams",
  "Checking each dish against your exclusions",
  "Adding up every day's totals",
];
const SINGLE_MESSAGES = ["Reading your pantry", "Sizing the portions", "Checking exclusions", "Calculating nutrition"];

/** Skeleton shaped like the result, with a quiet progress line and elapsed time. */
export default function LoadingKitchen({ mode, rows }: { mode: "week" | "single"; rows: number }) {
  const messages = mode === "week" ? WEEK_MESSAGES : SINGLE_MESSAGES;
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setSecs((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const msg = messages[Math.floor(secs / 3) % messages.length];
  return (
    <div role="status" aria-live="polite" data-testid="loading">
      <div className="mb-6 flex items-baseline justify-between gap-4 border-b border-line pb-3">
        <p className="display text-[1.6rem]">{msg}…</p>
        <p className="num text-[12px] text-stone">{secs}s</p>
      </div>
      {mode === "week" ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-2" aria-hidden>
          {Array.from({ length: 7 * rows }).map((_, k) => (
            <div key={k} className="rounded-[5px] border border-line bg-surface p-2.5">
              <div className="skeleton h-2.5 w-10 rounded-sm" />
              <div className="skeleton mt-2 h-4 w-full rounded-sm" />
              <div className="skeleton mt-1 h-4 w-2/3 rounded-sm" />
              <div className="skeleton mt-3 h-2.5 w-1/2 rounded-sm" />
            </div>
          ))}
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-3" aria-hidden>
          {[0, 1, 2].map((k) => (
            <div key={k} className="overflow-hidden rounded-md border border-line bg-surface">
              <div className="skeleton aspect-[4/3]" />
              <div className="space-y-2 p-4">
                <div className="skeleton h-6 w-3/4 rounded-sm" />
                <div className="skeleton h-3 w-full rounded-sm" />
                <div className="skeleton h-3 w-1/2 rounded-sm" />
              </div>
            </div>
          ))}
        </div>
      )}
      {mode === "week" && secs > 20 && (
        <p className="mt-4 text-[12px] text-stone">A live week picks every dish first, then writes the recipes in small batches in parallel.</p>
      )}
    </div>
  );
}
