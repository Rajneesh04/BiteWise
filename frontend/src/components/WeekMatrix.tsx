"use client";

import { RefreshCw } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { keyIngredients } from "@/lib/grocery";
import { SLOT_LABEL, dayTotals, deviationTone, fmtInt, sharePercents } from "@/lib/mealPlan";
import { formatQuantity, ingredientName } from "@/lib/format";
import { useMacrosVisible } from "@/lib/account";
import type { DayPlan, Macros, MealSlot, NutritionTargets, PlannedMeal, WeekPlan } from "@/lib/types";
import { LockChip } from "./Account";
import DayView from "./DayView";
import { SLOT_TONES } from "./InputStudio";
import { useIsWide } from "./useMedia";
import { DAY_LOCK_LABEL, DAY_VERDICT, mealKey } from "./weekShared";

export { DAY_LOCK_LABEL, mealKey } from "./weekShared";

/** Width of the canvas, not the viewport, decides the layout: the studio rail may be open. */
const MATRIX_MIN_WIDTH = 980;

interface Props {
  plan: WeekPlan;
  busy: Set<string>;
  errors: Record<string, string>;
  onOpen: (dayIndex: number, slot: MealSlot) => void;
  onSwap: (dayIndex: number, slot: MealSlot) => void;
}

/**
 * Monday–Sunday × selected slots. Phones get one day at a time (DayView, with `day` / `onDay`);
 * larger screens a true matrix when the canvas is wide, day cards otherwise.
 */
export default function WeekMatrix({ day, onDay, ...props }: Props & { day: number; onDay: (i: number) => void }) {
  const wide = useIsWide();
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [wide]);
  if (!wide) return <DayView {...props} day={day} onDay={onDay} />;
  return (
    <div ref={ref}>
      {width === null ? null : width >= MATRIX_MIN_WIDTH ? <Matrix {...props} /> : <DayCards {...props} />}
    </div>
  );
}

function Matrix({ plan, busy, errors, onOpen, onSwap }: Props) {
  const pct = sharePercents(plan.meal_slots);
  const macros = useMacrosVisible(plan.locked);
  return (
    <div className="overflow-x-auto scroll-quiet" data-testid="week-matrix">
      <table className="w-full min-w-[960px] table-fixed border-separate border-spacing-0">
        <caption className="sr-only">Seven-day menu, meals by day</caption>
        <colgroup>
          <col className="w-[7.5rem]" />
          {plan.days.map((d) => (
            <col key={d.index} />
          ))}
        </colgroup>
        <thead>
          <tr>
            <td />
            {plan.days.map((d) => (
              <th key={d.index} scope="col" className="px-1.5 pb-2.5 text-left align-bottom font-normal">
                <span className="display block text-[1.6rem] text-ink">{d.name.slice(0, 3)}</span>
                <span className="sr-only">{d.name}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {plan.meal_slots.map((slot) => {
            const share = plan.slot_shares.find((s) => s.slot === slot);
            return (
              <tr key={slot}>
                <th scope="row" className="border-t border-line py-2.5 pr-3 text-left align-top font-normal">
                  <span className="flex items-center gap-2 text-[14px] font-semibold text-ink">
                    <span aria-hidden className="size-2 rounded-full" style={{ background: SLOT_TONES[slot] }} />
                    {SLOT_LABEL[slot]}
                  </span>
                  <span className="num mt-1 block pl-4 text-[11px] text-stone">{pct[slot]}% of day</span>
                  {share && <span className="num block pl-4 text-[11px] text-stone">{fmtInt(share.targets.calories)} kcal</span>}
                </th>
                {plan.days.map((d) => {
                  const meal = d.meals.find((m) => m.slot === slot);
                  return (
                    <td key={d.index} className="border-t border-line p-1.5 align-top">
                      {meal && (
                        <MealCell
                          meal={meal}
                          day={d}
                          macros={macros}
                          busy={busy.has(mealKey(d.index, slot))}
                          error={errors[mealKey(d.index, slot)]}
                          onOpen={() => onOpen(d.index, slot)}
                          onSwap={() => onSwap(d.index, slot)}
                        />
                      )}
                    </td>
                  );
                })}
              </tr>
            );
          })}
          <tr>
            <th scope="row" className="border-t-2 border-ink py-2.5 pr-3 text-left align-top text-[13px] font-semibold">
              Day total
              <span className="num mt-1 block text-[11px] font-normal text-stone">vs target</span>
            </th>
            {macros && plan.days.every((d) => dayTotals(d)) ? (
              plan.days.map((d) => (
                <td key={d.index} className="border-t-2 border-ink px-1.5 py-2.5 align-top">
                  <DayFooter totals={dayTotals(d)!} target={plan.daily_targets} stacked />
                </td>
              ))
            ) : (
              <td colSpan={plan.days.length} className="border-t-2 border-ink px-1.5 py-2.5 align-top">
                <LockChip label={DAY_LOCK_LABEL} testId="lock-day-totals" />
              </td>
            )}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function DayCards({ plan, busy, errors, onOpen, onSwap }: Props) {
  const macros = useMacrosVisible(plan.locked);
  return (
    <div className="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(min(100%,17rem),1fr))]" data-testid="week-cards">
      {plan.days.map((d) => (
        <article key={d.index} className="rounded-md border border-line bg-surface" data-testid="day-card" aria-labelledby={`day-${d.index}`}>
          <header className="flex items-baseline justify-between border-b border-line px-3.5 py-2.5">
            <h3 id={`day-${d.index}`} className="display text-[1.6rem]">
              {d.name}
            </h3>
          </header>
          <div className="divide-y divide-line">
            {d.meals.map((m) => (
              <div key={m.slot} className="p-1.5">
                <MealCell
                  meal={m}
                  day={d}
                  macros={macros}
                  showSlot
                  busy={busy.has(mealKey(d.index, m.slot))}
                  error={errors[mealKey(d.index, m.slot)]}
                  onOpen={() => onOpen(d.index, m.slot)}
                  onSwap={() => onSwap(d.index, m.slot)}
                />
              </div>
            ))}
          </div>
          <footer className="border-t-2 border-ink px-3.5 py-2.5">
            {(() => {
              const totals = macros ? dayTotals(d) : null;
              return totals ? <DayFooter totals={totals} target={plan.daily_targets} /> : <LockChip label={DAY_LOCK_LABEL} testId="lock-day-totals" />;
            })()}
          </footer>
        </article>
      ))}
    </div>
  );
}

function MealCell({
  meal,
  day,
  busy,
  error,
  showSlot,
  macros,
  onOpen,
  onSwap,
}: {
  meal: PlannedMeal;
  day: DayPlan;
  macros: boolean;
  busy: boolean;
  error?: string;
  showSlot?: boolean;
  onOpen: () => void;
  onSwap: () => void;
}) {
  const r = meal.recipe;
  const nutrition = macros ? r.nutrition : null;
  const label = `${day.name} ${SLOT_LABEL[meal.slot].toLowerCase()}`;
  return (
    <div
      className="group relative flex h-full flex-col rounded-[5px] border border-transparent p-2 transition-colors hover:border-line-strong hover:bg-surface"
      data-testid="meal-cell"
      data-slot={meal.slot}
      data-day={day.index}
      data-recipe-id={r.id}
      aria-busy={busy}
    >
      <div className="flex items-start justify-between gap-1">
        {showSlot ? (
          <span className="flex items-center gap-1.5 text-[12px] font-semibold text-stone">
            <span aria-hidden className="size-1.5 rounded-full" style={{ background: SLOT_TONES[meal.slot] }} />
            {SLOT_LABEL[meal.slot]}
          </span>
        ) : (
          <span className="num text-[11px] text-stone">{r.prep_minutes + r.cook_minutes} min</span>
        )}
        <button
          type="button"
          onClick={onSwap}
          disabled={busy}
          aria-label={`Swap ${label}`}
          title="Swap dish"
          data-testid="swap-dish"
          className="relative z-10 -mr-1 -mt-1 grid size-7 place-items-center rounded text-stone transition-colors hover:bg-terracotta-wash hover:text-terracotta-deep disabled:opacity-40"
        >
          <RefreshCw className={`size-3.5 ${busy ? "motion-safe:animate-spin" : ""}`} />
        </button>
      </div>
      <h4 className="mt-0.5">
        <button
          type="button"
          onClick={onOpen}
          className="text-left font-serif text-[1.075rem] leading-[1.15] text-ink after:absolute after:inset-0 after:content-[''] focus-visible:outline-none group-has-[:focus-visible]:underline"
          data-testid="meal-title"
        >
          {r.name}
        </button>
      </h4>
      {showSlot && <span className="num mt-1 text-[11px] text-stone">{r.prep_minutes + r.cook_minutes} min, serves {r.servings}</span>}
      <ul className="mt-1.5 space-y-0.5" aria-label="Key ingredients">
        {keyIngredients(r).map((i) => (
          <li key={i.name} className="flex gap-1.5 text-[11px] leading-snug text-stone">
            <span className="num shrink-0 text-ink">{formatQuantity(i.quantity, i.unit)}</span>
            <span className="truncate">{ingredientName(i)}</span>
          </li>
        ))}
      </ul>
      <div className="mt-auto pt-2">
        {!nutrition ? (
          <LockChip compact label="Macros" srSuffix=": sign in to see them" />
        ) : nutrition.status !== "unverifiable" ? (
          <MacroLine m={nutrition.per_serving} />
        ) : (
          <span className="text-[11px] text-stone">Nutrition unverified</span>
        )}
        {meal.repeat && <span className="mt-1 inline-block rounded-sm bg-line/70 px-1.5 text-[10px] text-stone">Repeat</span>}
      </div>
      {error && (
        <p role="alert" className="relative z-10 mt-1.5 text-[11px] leading-snug text-brick">
          {error}
        </p>
      )}
      {busy && (
        <div className="absolute inset-0 z-20 rounded-[5px] bg-surface/85" role="status">
          <div className="skeleton m-2 h-3 w-1/2 rounded-sm" />
          <div className="skeleton mx-2 h-4 w-4/5 rounded-sm" />
          <div className="skeleton mx-2 mt-1.5 h-3 w-2/3 rounded-sm" />
          <span className="sr-only">Swapping {label}</span>
        </div>
      )}
    </div>
  );
}

export function MacroLine({ m }: { m: Macros }) {
  return (
    <p className="num flex flex-wrap items-baseline gap-x-2 text-[11px] leading-tight" data-testid="meal-macros">
      <span className="text-[13px] font-semibold text-ink">{fmtInt(m.calories)}</span>
      <span className="-ml-1.5 text-stone">kcal</span>
      <span className="text-sage">P{Math.round(m.protein_g)}</span>
      <span className="text-ochre-ink">C{Math.round(m.carbs_g)}</span>
      <span className="text-slate">F{Math.round(m.fat_g)}</span>
    </p>
  );
}

const TONE = { ok: "text-ink", near: "text-ochre-ink", off: "text-brick" } as const;

/** Daily totals vs the daily target; colour marks how far each value is off. */
export function DayFooter({ totals, target, stacked = false }: { totals: Macros; target: NutritionTargets; stacked?: boolean }) {
  const parts: [string, number, number | null, string][] = [
    ["kcal", totals.calories, target.calories, ""],
    ["P", totals.protein_g, target.protein_g, "g"],
    ["C", totals.carbs_g, target.carbs_g, "g"],
    ["F", totals.fat_g, target.fat_g, "g"],
  ];
  const calTone = deviationTone(totals.calories, target.calories);
  const verdict = DAY_VERDICT[calTone];
  return (
    <div data-testid="day-footer">
      <p className={`num text-[12px] leading-relaxed ${stacked ? "" : "flex flex-wrap gap-x-1.5"}`}>
        {parts.map(([label, v, t, unit], i) => (
          <span key={label} className={`${stacked ? "block" : ""} ${t != null ? TONE[deviationTone(v, t)] : "text-ink"}`}>
            {!stacked && i > 0 && <span className="mr-1.5 text-stone">•</span>}
            {label === "kcal" ? `${fmtInt(v)} kcal` : `${Math.round(v)}${unit} ${label}`}
          </span>
        ))}
      </p>
      <p className="num mt-1 text-[11px] text-stone">
        of {fmtInt(target.calories)} / {Math.round(target.protein_g)} / {Math.round(target.carbs_g ?? 0)} / {Math.round(target.fat_g ?? 0)}
      </p>
      <p className={`mt-0.5 text-[11px] font-medium ${calTone === "ok" ? "text-sage" : TONE[calTone]}`}>{verdict}</p>
    </div>
  );
}
