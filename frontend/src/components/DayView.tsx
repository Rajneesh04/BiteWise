"use client";

import { ChevronLeft, ChevronRight, Lock, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useMacrosVisible } from "@/lib/account";
import { SLOT_LABEL, dayTotals, deviationTone, fmtInt } from "@/lib/mealPlan";
import type { DayPlan, MealSlot, PlannedMeal, WeekPlan } from "@/lib/types";
import { LockChip } from "./Account";
import { useReducedMotion } from "./useMedia";
import { DAY_LOCK_LABEL, DAY_VERDICT, mealKey, type Tone } from "./weekShared";

const DOT: Record<Tone, string> = { ok: "bg-sage", near: "bg-ochre", off: "bg-brick" };
const PILL: Record<Tone, string> = { ok: "bg-sage-wash text-sage", near: "bg-ochre-wash text-ochre-ink", off: "bg-brick-wash text-brick" };
const TILE: Record<MealSlot, [string, string]> = {
  breakfast: ["BRK", "bg-ochre-wash text-ochre-ink"],
  lunch: ["LUN", "bg-sage-wash text-sage"],
  snack: ["SNK", "bg-slate-wash text-slate"],
  dinner: ["DIN", "bg-terracotta-wash text-brick"],
};
/** Horizontal travel (px) that turns a drag on the day into a day change. */
const SWIPE_PX = 50;

const short = (d: DayPlan) => d.name.slice(0, 3);

interface Props {
  plan: WeekPlan;
  busy: Set<string>;
  errors: Record<string, string>;
  /** Position in `plan.days` of the day shown. */
  day: number;
  onDay: (i: number) => void;
  onOpen: (dayIndex: number, slot: MealSlot) => void;
  onSwap: (dayIndex: number, slot: MealSlot) => void;
}

/** The week on a phone: one day at a time, picked from a row of day chips or by swiping. */
export default function DayView({ plan, busy, errors, day, onDay, onOpen, onSwap }: Props) {
  const macros = useMacrosVisible(plan.locked);
  const reduced = useReducedMotion();
  const n = plan.days.length;
  const i = Math.min(Math.max(0, day), n - 1);
  const d = plan.days[i];
  const t = plan.daily_targets;
  const totals = plan.days.map((x) => (macros ? dayTotals(x) : null));
  const known = totals.every((x) => x !== null) ? (totals as NonNullable<(typeof totals)[number]>[]) : null;
  const avg = (k: "calories" | "protein_g") => (known ? known.reduce((a, x) => a + x[k], 0) / Math.max(1, known.length) : 0);
  const go = (to: number) => onDay((to + n) % n);
  const prev = plan.days[(i - 1 + n) % n];
  const next = plan.days[(i + 1) % n];

  // Keep the selected chip in view when the row scrolls (narrow phones), without moving the page.
  const listRef = useRef<HTMLDivElement>(null);
  const chipRefs = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => {
    const list = listRef.current;
    const chip = chipRefs.current[i];
    if (!list || !chip || list.scrollWidth <= list.clientWidth) return;
    if (chip.offsetLeft < list.scrollLeft || chip.offsetLeft + chip.offsetWidth > list.scrollLeft + list.clientWidth) list.scrollLeft = chip.offsetLeft - 16;
  }, [i]);

  const onChipKey = (e: KeyboardEvent) => {
    const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: n - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const j = (to + n) % n;
    onDay(j);
    chipRefs.current[j]?.focus();
  };

  // Swipe: a mostly-horizontal drag switches day. Vertical drags stay page scrolls (touch-action: pan-y).
  const drag = useRef<{ x: number; y: number; id: number; mode: "pending" | "swipe" | "none" } | null>(null);
  const [dx, setDx] = useState(0);
  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    drag.current = { x: e.clientX, y: e.clientY, id: e.pointerId, mode: "pending" };
  };
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const s = drag.current;
    if (!s || s.id !== e.pointerId) return;
    const mx = e.clientX - s.x;
    const my = e.clientY - s.y;
    if (s.mode === "pending") {
      if (Math.abs(mx) > 10 && Math.abs(mx) > Math.abs(my) * 1.2) {
        s.mode = "swipe";
        // Captured, the release no longer lands on (and clicks) the card under the finger.
        e.currentTarget.setPointerCapture(e.pointerId);
      } else if (Math.abs(my) > 10) s.mode = "none";
    }
    if (s.mode === "swipe" && !reduced) setDx(mx);
  };
  const onEnd = (e: PointerEvent<HTMLDivElement>, commit: boolean) => {
    const s = drag.current;
    if (!s || s.id !== e.pointerId) return;
    drag.current = null;
    setDx(0);
    const mx = e.clientX - s.x;
    if (commit && s.mode === "swipe" && Math.abs(mx) > SWIPE_PX) go(i + (mx < 0 ? 1 : -1));
  };

  const dayTotal = totals[i];
  const tone = dayTotal ? deviationTone(dayTotal.calories, t.calories) : null;

  return (
    <div data-testid="day-view">
      <div ref={listRef} role="tablist" aria-label="Days" onKeyDown={onChipKey} className="relative -mx-4 flex gap-1.5 overflow-x-auto px-4 py-1 scroll-quiet [scrollbar-width:none]">
        {plan.days.map((x, j) => {
          const sel = j === i;
          const tot = totals[j];
          const chipTone = tot ? deviationTone(tot.calories, t.calories) : null;
          return (
            <button
              key={x.index}
              ref={(el) => {
                chipRefs.current[j] = el;
              }}
              type="button"
              role="tab"
              id={`day-chip-${j}`}
              aria-selected={sel}
              aria-controls="day-panel"
              tabIndex={sel ? 0 : -1}
              onClick={() => onDay(j)}
              data-testid={`day-chip-${j}`}
              data-day={x.index}
              className={`flex h-16 min-w-11 flex-1 shrink-0 flex-col items-center justify-center gap-0.5 rounded-xl border transition-colors ${
                sel ? "border-ink bg-ink text-canvas" : "border-line bg-surface text-ink hover:border-line-strong"
              }`}
            >
              <span className="text-[12px] font-semibold">{short(x)}</span>
              {tot ? (
                <span className="num text-[11px]">
                  {Math.round(tot.calories)}
                  <span className="sr-only"> kcal, {DAY_VERDICT[chipTone!].toLowerCase()}</span>
                </span>
              ) : (
                <Lock aria-hidden className={`size-2.5 ${sel ? "text-canvas/70" : "text-stone/70"}`} />
              )}
              {chipTone && <span aria-hidden className={`size-1.5 rounded-full ${DOT[chipTone]}`} />}
            </button>
          );
        })}
      </div>

      <div
        id="day-panel"
        role="tabpanel"
        aria-labelledby={`day-chip-${i}`}
        data-testid="day-panel"
        data-day={d.index}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={(e) => onEnd(e, true)}
        onPointerCancel={(e) => onEnd(e, false)}
        style={{ touchAction: "pan-y", transform: dx ? `translateX(${dx * 0.6}px)` : undefined, transition: dx ? "none" : undefined }}
        className="transition-transform duration-200"
      >
        <div key={d.index} className="pt-3 motion-safe:animate-fade">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="display text-[1.6rem] text-ink" data-testid="day-name">
              {d.name}
            </h2>
            {tone && (
              <span className={`rounded-full px-2 py-0.5 text-[12px] font-semibold ${PILL[tone]}`} data-testid="day-verdict">
                {DAY_VERDICT[tone]}
              </span>
            )}
          </div>
          {dayTotal ? (
            <div className="mt-2 grid grid-cols-2 gap-2.5" data-testid="day-bars">
              <Bar label="Calories" value={`${fmtInt(dayTotal.calories)} / ${fmtInt(t.calories)}`} pct={dayTotal.calories / t.calories} fill="bg-ink" />
              <Bar label="Protein" value={`${Math.round(dayTotal.protein_g)} / ${Math.round(t.protein_g)} g`} pct={dayTotal.protein_g / t.protein_g} fill="bg-sage" />
            </div>
          ) : (
            <div className="mt-2">
              <LockChip label={DAY_LOCK_LABEL} testId="lock-day-totals" />
            </div>
          )}

          <ul className="mt-3.5 flex flex-col gap-2.5">
            {d.meals.map((m) => (
              <MealCard
                key={m.slot}
                meal={m}
                day={d}
                macros={macros}
                busy={busy.has(mealKey(d.index, m.slot))}
                error={errors[mealKey(d.index, m.slot)]}
                onOpen={() => onOpen(d.index, m.slot)}
                onSwap={() => onSwap(d.index, m.slot)}
              />
            ))}
          </ul>
        </div>
      </div>

      <div className="sticky bottom-0 z-20 -mx-4 mt-4 flex items-center justify-between gap-2 border-t border-line bg-canvas px-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] pt-2 sm:-mx-8 sm:px-6">
        <button type="button" onClick={() => go(i - 1)} className="flex h-11 items-center gap-1 rounded-md px-3 text-[14px] font-medium text-stone hover:text-ink" data-testid="day-prev">
          <ChevronLeft aria-hidden className="size-4" />
          {short(prev)}
          <span className="sr-only">, previous day</span>
        </button>
        <span className="num truncate text-center text-[12px] text-stone" data-testid="week-average">
          {known ? `Week avg ${fmtInt(avg("calories"))} kcal · ${Math.round(avg("protein_g"))} g P` : `Day ${i + 1} of ${n}`}
        </span>
        <button type="button" onClick={() => go(i + 1)} className="flex h-11 items-center gap-1 rounded-md px-3 text-[14px] font-semibold text-ink hover:bg-line/50" data-testid="day-next">
          {short(next)}
          <span className="sr-only">, next day</span>
          <ChevronRight aria-hidden className="size-4" />
        </button>
      </div>
    </div>
  );
}

function Bar({ label, value, pct, fill }: { label: string; value: string; pct: number; fill: string }) {
  return (
    <div>
      <div className="flex justify-between gap-2 text-[12px] text-stone">
        <span>{label}</span>
        <span className="num text-ink">{value}</span>
      </div>
      <div aria-hidden className="mt-1 h-1.5 rounded-full bg-line">
        <div className={`h-1.5 rounded-full ${fill}`} style={{ width: `${Math.min(100, Math.max(0, pct * 100))}%` }} />
      </div>
    </div>
  );
}

function MealCard({
  meal,
  day,
  macros,
  busy,
  error,
  onOpen,
  onSwap,
}: {
  meal: PlannedMeal;
  day: DayPlan;
  macros: boolean;
  busy: boolean;
  error?: string;
  onOpen: () => void;
  onSwap: () => void;
}) {
  const r = meal.recipe;
  const m = macros && r.nutrition && r.nutrition.status !== "unverifiable" ? r.nutrition.per_serving : null;
  const label = `${day.name} ${SLOT_LABEL[meal.slot].toLowerCase()}`;
  const [abbr, tile] = TILE[meal.slot];
  return (
    <li>
      <div
        className="relative flex items-center gap-3 rounded-[14px] border border-line bg-surface py-3 pl-3.5 pr-2 transition-colors hover:border-line-strong has-[:focus-visible]:border-ink"
        data-testid="meal-cell"
        data-slot={meal.slot}
        data-day={day.index}
        data-recipe-id={r.id}
        aria-busy={busy}
      >
        <span aria-hidden className={`grid size-[52px] shrink-0 place-items-center rounded-xl text-[11px] font-bold tracking-[0.04em] ${tile}`}>
          {abbr}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-stone">{SLOT_LABEL[meal.slot]}</p>
          <h3>
            <button
              type="button"
              onClick={onOpen}
              data-testid="meal-title"
              className="block w-full truncate text-left font-serif text-[1.25rem] leading-[1.15] text-ink after:absolute after:inset-0 after:rounded-[14px] after:content-[''] focus-visible:outline-none"
            >
              {r.name}
            </button>
          </h3>
          <p className="mt-0.5 truncate text-[12px] text-stone">
            {r.prep_minutes + r.cook_minutes} min ·{" "}
            {m ? (
              <span data-testid="meal-macros">
                {fmtInt(m.calories)} kcal · {Math.round(m.protein_g)} g protein
              </span>
            ) : macros ? (
              "nutrition unverified"
            ) : (
              `serves ${r.servings}`
            )}
            {meal.repeat && " · repeat"}
          </p>
        </div>
        <button
          type="button"
          onClick={onSwap}
          disabled={busy}
          aria-label={`Swap ${label}`}
          title="Swap dish"
          data-testid="swap-dish"
          className="relative z-10 grid size-11 shrink-0 place-items-center rounded-[10px] text-stone transition-colors hover:bg-terracotta-wash hover:text-terracotta-deep disabled:opacity-40"
        >
          <RefreshCw aria-hidden className={`size-[18px] ${busy ? "motion-safe:animate-spin" : ""}`} />
        </button>
        {busy && (
          <div className="absolute inset-0 z-20 rounded-[14px] bg-surface/85" role="status">
            <div className="skeleton m-3 h-3 w-1/3 rounded-sm" />
            <div className="skeleton mx-3 h-4 w-3/5 rounded-sm" />
            <span className="sr-only">Swapping {label}</span>
          </div>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-1.5 px-1 text-[12px] leading-snug text-brick">
          {error}
        </p>
      )}
    </li>
  );
}
