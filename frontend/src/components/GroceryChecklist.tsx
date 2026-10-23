"use client";

import { formatAmounts, type GroceryList } from "@/lib/grocery";
import { btnQuiet } from "./controls";

export default function GroceryChecklist({
  list,
  tips,
  checked,
  onToggle,
  onReset,
  servings,
}: {
  list: GroceryList;
  tips: string[];
  checked: Set<string>;
  onToggle: (id: string) => void;
  onReset: () => void;
  servings: number;
}) {
  const done = list.groups.reduce((a, g) => a + g.items.filter((i) => checked.has(i.id)).length, 0);
  return (
    <div data-testid="grocery-checklist">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3 border-b border-line pb-4">
        <div>
          <p className="text-[13px] text-stone">
            Everything for {list.mealCount} meals, cooking for {servings}. Quantities are totals for the week.
          </p>
          <p className="num mt-1 text-[13px] text-ink" aria-live="polite" data-testid="grocery-progress">
            {done} of {list.itemCount} ticked
          </p>
        </div>
        {done > 0 && (
          <button type="button" onClick={onReset} className={btnQuiet}>
            Untick all
          </button>
        )}
      </div>

      <div className="gap-10 md:columns-2">
        {list.groups.map((g) => (
          <section key={g.id} className="mb-7 break-inside-avoid" aria-labelledby={`grocery-${g.id}`}>
            <h3 id={`grocery-${g.id}`} className="display mb-1.5 flex items-baseline justify-between border-b border-ink pb-1 text-[1.4rem]">
              {g.title}
              <span className="num font-sans text-[11px] text-stone">{g.items.length}</span>
            </h3>
            <ul>
              {g.items.map((i) => {
                const on = checked.has(i.id);
                return (
                  <li key={i.id} className="border-b border-line last:border-0">
                    <label className="flex cursor-pointer items-start gap-3 py-2">
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() => onToggle(i.id)}
                        data-testid="grocery-item"
                        className="mt-0.5 size-4 shrink-0 cursor-pointer accent-terracotta-deep"
                      />
                      <span className={`flex-1 text-[14px] leading-snug ${on ? "text-stone line-through" : "text-ink"}`}>
                        {i.name}
                        <span className="block text-[11px] text-stone no-underline">
                          {i.uses} meal{i.uses === 1 ? "" : "s"}
                          {i.onHand && <span className="ml-2 font-medium text-sage">you listed this</span>}
                          {i.pantryStaple && !i.onHand && <span className="ml-2">pantry staple</span>}
                        </span>
                      </span>
                      <span className={`num shrink-0 pt-px text-right text-[13px] ${on ? "text-stone" : "text-ink"}`}>{formatAmounts(i)}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>

      <section className="mt-4 rounded-md border border-line bg-surface p-5" aria-labelledby="prep-tips">
        <h3 id="prep-tips" className="display text-[1.5rem]">
          Batch prep for the week
        </h3>
        <ul className="mt-2 list-disc space-y-1.5 pl-5 text-[14px] leading-relaxed text-stone marker:text-terracotta">
          {tips.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      </section>
    </div>
  );
}
