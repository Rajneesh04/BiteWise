// Wording for quotas and usage (limits always come from GET /api/me, never from here).

import type { Me, Quota, QuotaKind, QuotaWindow } from "./types";

export const QUOTA_LABEL: Record<QuotaKind, { one: string; many: string; title: string }> = {
  week: { one: "week", many: "weeks", title: "Weekly plans" },
  meal_swap: { one: "meal swap", many: "meal swaps", title: "Meal swaps" },
  dish: { one: "dish", many: "dishes", title: "Single dishes" },
  substitution: { one: "ingredient swap", many: "ingredient swaps", title: "Ingredient swaps" },
};

const WINDOW_LABEL: Record<QuotaWindow, string> = { lifetime: "", day: " today", "30d": " this month" };

export const quotaOf = (me: Me | null, kind: QuotaKind): Quota | null => me?.quotas.find((q) => q.kind === kind) ?? null;

const noun = (kind: QuotaKind, n: number) => (n === 1 ? QUOTA_LABEL[kind].one : QUOTA_LABEL[kind].many);

/** "12 Dec" in India time. */
export function formatResetDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
}

/** One line for a usage meter: "3 of 4 weeks left this month", "Unlimited weeks". */
export function meterText(q: Quota): string {
  if (q.limit === null) return `Unlimited ${QUOTA_LABEL[q.kind].many}`;
  if (q.limit === 0) return "Not included";
  const left = Math.max(0, q.remaining ?? q.limit - q.used);
  return `${left} of ${q.limit} ${noun(q.kind, q.limit)} left${WINDOW_LABEL[q.window]}`;
}

/**
 * The hint under the generate button: "1 free week · no sign-in needed" for guests,
 * "3 of 4 weeks left this month" for members, nothing when unlimited.
 */
export function usageHint(me: Me | null, kind: QuotaKind): string | null {
  const q = quotaOf(me, kind);
  if (!me || !q || q.limit === null) return null;
  const left = Math.max(0, q.remaining ?? q.limit - q.used);
  if (me.tier === "guest") {
    if (left > 0) return `${left} free ${noun(kind, left)}${WINDOW_LABEL[q.window]} · no sign-in needed`;
    return `Free ${QUOTA_LABEL[kind].many} used${WINDOW_LABEL[q.window]} · sign in for more`;
  }
  if (left > 0) return `${left} of ${q.limit} ${noun(kind, q.limit)} left${WINDOW_LABEL[q.window]}`;
  const when = formatResetDate(q.resets_at);
  return `No ${QUOTA_LABEL[kind].many} left${WINDOW_LABEL[q.window]}${when ? ` · more on ${when}` : ""}`;
}
