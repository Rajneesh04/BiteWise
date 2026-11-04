"use client";

import { X } from "lucide-react";
import { useEffect, useState } from "react";
import type { WeekProgress } from "@/lib/types";
import { btnQuiet } from "./controls";

const WEEK_MESSAGES = [
  "Splitting your daily macros across each meal",
  "Choosing seven days of dishes",
  "Writing the recipes",
  "Weighing every ingredient in grams",
  "Checking each dish against your exclusions",
  "Adding up every day's totals",
];
const SINGLE_MESSAGES = ["Reading your pantry", "Sizing the portions", "Checking exclusions", "Calculating nutrition"];

/** The headline and optional fraction for a progress event. */
export function progressLabel(p: WeekProgress): { text: string; done?: number; total?: number } {
  switch (p.stage) {
    case "planning":
      return { text: p.attempt > 1 ? "Rebalancing proteins across the week" : "Choosing seven days of dishes" };
    case "writing":
      return { text: "Writing the recipes", done: p.done, total: p.total };
    case "checking":
      return { text: "Checking variety across the week" };
    case "fixing":
      return { text: "Swapping out repeats", done: p.done, total: p.total };
  }
}

/** Skeleton shaped like the result, with live progress (when streamed), elapsed time and Cancel. */
export default function LoadingKitchen({
  mode,
  rows,
  progress,
  onCancel,
}: {
  mode: "week" | "single";
  rows: number;
  progress?: WeekProgress | null;
  onCancel?: () => void;
}) {
  const messages = mode === "week" ? WEEK_MESSAGES : SINGLE_MESSAGES;
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setSecs((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const label = progress ? progressLabel(progress) : { text: messages[Math.floor(secs / 3) % messages.length] };
  const pct = label.total ? Math.round(((label.done ?? 0) / label.total) * 100) : null;

  return (
    <div role="status" aria-live="polite" data-testid="loading">
      <div className="mb-6 border-b border-line pb-3">
        <div className="flex items-baseline justify-between gap-4">
          <p className="display text-[1.6rem]" data-testid="loading-message">
            {label.text}
            {label.total ? (
              <span className="num ml-2 align-middle text-[13px] text-stone">
                {label.done} of {label.total}
              </span>
            ) : (
              "…"
            )}
          </p>
          <div className="flex items-center gap-3">
            <p className="num text-[12px] text-stone">{secs}s</p>
            {onCancel && (
              <button type="button" onClick={onCancel} className={btnQuiet} data-testid="cancel-generation">
                <X className="size-4" /> Cancel
              </button>
            )}
          </div>
        </div>
        {pct != null && (
          <div className="mt-3 h-1 overflow-hidden rounded-full bg-line" role="progressbar" aria-label="Recipes written" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
            <div className="h-full bg-terracotta transition-[width] duration-500" style={{ width: `${pct}%` }} />
          </div>
        )}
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
      {mode === "week" && secs > 25 && (
        <p className="mt-4 text-[12px] text-stone">A whole week takes a little while to cook up. Thanks for waiting; you can cancel at any time.</p>
      )}
    </div>
  );
}
