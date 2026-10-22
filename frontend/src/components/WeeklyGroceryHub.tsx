"use client";

import { useState } from "react";
import { Check, CheckCircle2, Clipboard, ShoppingCart, Sparkles, X } from "lucide-react";
import type { Recipe } from "@/lib/types";
import { buildWeeklyGroceryPlan, type ConsolidatedItem } from "@/lib/grocery";
import { formatQuantity } from "@/lib/format";

export default function WeeklyGroceryHub({
  recipes,
  pantryItems,
  onClose,
}: {
  recipes: Recipe[];
  pantryItems: string[];
  onClose: () => void;
}) {
  const summary = buildWeeklyGroceryPlan(recipes, pantryItems);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(() => {
    // By default, pre-check items that are already in the pantry
    const initial = new Set<string>();
    for (const dept of summary.departments) {
      for (const item of dept.items) {
        if (item.inPantry) initial.add(item.id);
      }
    }
    return initial;
  });
  const [copied, setCopied] = useState(false);

  const toggleCheck = (id: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const copyToClipboard = async () => {
    const neededLines: string[] = [];
    for (const dept of summary.departments) {
      const neededInDept = dept.items.filter((item) => !checkedIds.has(item.id));
      if (neededInDept.length > 0) {
        neededLines.push(`\n[${dept.title}]`);
        for (const item of neededInDept) {
          neededLines.push(`• ${formatQuantity(item.totalQuantity, item.unit)} ${item.name}`);
        }
      }
    }
    const text = `🛒 BiteWise Weekly Grocery Checklist (${recipes.length} Meals):\n${neededLines.join("\n")}`;
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2400);
  };

  const totalRemainingToBuy = summary.totalItemsCount - checkedIds.size;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4 backdrop-blur-sm animate-fadeIn" role="dialog" aria-modal="true">
      <div className="relative flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-[var(--radius-card)] border border-line bg-paper shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-line/80 bg-cream/80 p-4 sm:p-5 backdrop-blur">
          <div>
            <div className="flex items-center gap-2">
              <span className="grid size-7 sm:size-8 place-items-center rounded-xl bg-leaf text-white shadow-sm">
                <ShoppingCart className="size-3.5 sm:size-4" />
              </span>
              <h3 className="font-display text-xl sm:text-2xl font-bold tracking-tight text-ink">
                Consolidated Grocery List
              </h3>
            </div>
            <p className="mt-1 text-xs text-ink-soft">
              Aggregated from all {recipes.length} weekly recipes with zero food-waste crossover.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="grid size-8 sm:size-9 place-items-center rounded-full border border-line bg-white text-ink transition hover:border-tomato hover:text-tomato"
            aria-label="Close grocery list"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* Efficiency banner */}
        <div className="grid grid-cols-3 gap-2 border-b border-line/60 bg-cream-deep/40 px-4 py-2 sm:px-5 sm:py-2.5 text-center text-xs">
          <div className="rounded-xl bg-white/70 p-1.5 sm:p-2 border border-line/50">
            <span className="block text-ink-soft text-[10px] font-semibold uppercase">Pantry Stocked</span>
            <span className="font-display text-sm sm:text-base font-bold text-leaf-dark">{summary.pantryEfficiencyPct}%</span>
          </div>
          <div className="rounded-xl bg-white/70 p-1.5 sm:p-2 border border-line/50">
            <span className="block text-ink-soft text-[10px] font-semibold uppercase">Items to Buy</span>
            <span className="font-display text-sm sm:text-base font-bold text-carrot-dark">{totalRemainingToBuy}</span>
          </div>
          <div className="rounded-xl bg-white/70 p-1.5 sm:p-2 border border-line/50">
            <span className="block text-ink-soft text-[10px] font-semibold uppercase">Total Ingredients</span>
            <span className="font-display text-sm sm:text-base font-bold text-ink">{summary.totalItemsCount}</span>
          </div>
        </div>

        {/* Scrollable list grouped by aisle */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {summary.departments.map((dept) => (
            <div key={dept.id} className="space-y-2">
              <div className="flex items-center justify-between">
                <h4 className="flex items-center gap-2 text-xs sm:text-sm font-bold text-ink">
                  <span>{dept.emoji}</span>
                  <span>{dept.title}</span>
                  <span className="rounded-full bg-cream-deep px-1.5 py-0.2 text-[10px] font-semibold text-ink-soft">
                    {dept.items.length}
                  </span>
                </h4>
              </div>

              <ul className="divide-y divide-line/40 rounded-xl border border-line/70 bg-white/80 overflow-hidden shadow-sm">
                {dept.items.map((item) => {
                  const isChecked = checkedIds.has(item.id);
                  return (
                    <li
                      key={item.id}
                      onClick={() => toggleCheck(item.id)}
                      className={`flex cursor-pointer items-center justify-between gap-3 p-2.5 transition select-none ${
                        isChecked ? "bg-cream/40 opacity-60" : "hover:bg-cream-deep/30"
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={isChecked}
                          className={`grid size-5 shrink-0 place-items-center rounded-md border transition ${
                            isChecked
                              ? "border-leaf bg-leaf text-white"
                              : "border-line bg-white hover:border-leaf"
                          }`}
                        >
                          {isChecked && <Check className="size-3.5 stroke-[3]" />}
                        </button>
                        <div className="min-w-0">
                          <span className={`text-sm font-medium ${isChecked ? "line-through text-ink-soft" : "text-ink"}`}>
                            {item.name}
                          </span>
                          {/* Crossover badge: which days use this ingredient */}
                          {item.daysUsed.length > 1 && (
                            <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-leaf-soft px-2 py-0.5 text-[10px] font-semibold text-leaf-dark">
                              <Sparkles className="size-2.5" />
                              Used in {item.daysUsed.map((d) => d.dayName.slice(0, 3)).join(", ")}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-xs font-semibold tabular-nums text-ink-soft">
                          {formatQuantity(item.totalQuantity, item.unit)}
                        </span>
                        {item.inPantry && (
                          <span className="rounded-full bg-cream-deep px-2 py-0.5 text-[10px] font-medium text-ink-soft">
                            In pantry
                          </span>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>

        {/* Footer actions */}
        <div className="flex items-center justify-between border-t border-line bg-cream/70 p-4">
          <p className="text-xs text-ink-soft">
            {totalRemainingToBuy === 0 ? "🎉 Everything is checked off!" : `${totalRemainingToBuy} item${totalRemainingToBuy > 1 ? "s" : ""} left to buy`}
          </p>
          <button
            type="button"
            onClick={copyToClipboard}
            className="inline-flex items-center gap-2 rounded-full bg-ink px-5 py-2.5 text-xs font-semibold text-white shadow-sm transition hover:bg-leaf-dark"
          >
            {copied ? (
              <>
                <CheckCircle2 className="size-4 text-leaf-soft" />
                Copied to clipboard!
              </>
            ) : (
              <>
                <Clipboard className="size-4" />
                Copy Needed Items
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
