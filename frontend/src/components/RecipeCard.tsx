"use client";

import { ChevronDown, Heart, RefreshCw } from "lucide-react";
import { useState } from "react";
import { useMacrosVisible } from "@/lib/account";
import { TARGET_LABEL, formatQuantity, ingredientName, totalMinutes } from "@/lib/format";
import { fmtInt } from "@/lib/mealPlan";
import type { NutritionTargets, Recipe } from "@/lib/types";
import { LockChip } from "./Account";
import { btnSecondary } from "./controls";

const TONE = {
  good: "text-sage",
  ok: "text-ochre-ink",
  warn: "text-brick",
  muted: "text-stone",
};

/** One suggestion in single-dish mode, shown as the full recipe so the page reads like a menu card. */
export default function RecipeCard({
  recipe,
  targets,
  locked,
  saved,
  busy,
  onOpen,
  onToggleSave,
  onRegenerate,
}: {
  recipe: Recipe;
  targets: NutritionTargets;
  /** `locked` of the menu the card belongs to. */
  locked?: string[];
  saved: boolean;
  busy: boolean;
  onOpen: () => void;
  onToggleSave: () => void;
  onRegenerate: () => void;
}) {
  const [collapsibleOpen, setCollapsibleOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<"all" | "ingredients" | "method">("all");
  const macros = useMacrosVisible(locked);
  const nutrition = macros ? recipe.nutrition : null;
  const check = macros ? recipe.target_check : null;
  const m = nutrition?.per_serving;
  const verifiable = !!nutrition && nutrition.status !== "unverifiable";
  const target = check ? TARGET_LABEL[check.status] : null;
  const rows: [string, number, number | null, string, string][] = m
    ? [
        ["kcal", m.calories, targets.calories, "", "text-ink"],
        ["protein", m.protein_g, targets.protein_g, " g", "text-sage"],
        ["carbs", m.carbs_g, targets.carbs_g, " g", "text-ochre-ink"],
        ["fat", m.fat_g, targets.fat_g, " g", "text-slate"],
      ]
    : [];

  return (
    <article data-testid="recipe-card" data-recipe-id={recipe.id} aria-busy={busy} className="relative flex flex-col rounded-md border border-line bg-surface">
      <header className="border-b border-line px-5 pb-4 pt-5">
        <div className="flex items-start justify-between gap-3">
          <p className="num text-[11px] text-stone">
            {recipe.cuisine}, {totalMinutes(recipe)} min, serves {recipe.servings}
          </p>
          <button
            type="button"
            onClick={onToggleSave}
            aria-pressed={saved}
            aria-label={saved ? `Unsave ${recipe.name}` : `Save ${recipe.name}`}
            data-testid="save-button"
            className="-mr-1.5 -mt-1.5 grid size-8 place-items-center rounded-md text-stone hover:bg-line/60 hover:text-terracotta-deep"
          >
            <Heart className={`size-4 ${saved ? "fill-terracotta text-terracotta" : ""}`} />
          </button>
        </div>
        <h3 className="mt-1">
          <button type="button" onClick={onOpen} className="display text-left text-[2rem] leading-[1.05] text-ink decoration-line-strong underline-offset-4 hover:underline" data-testid="recipe-name">
            {recipe.name}
          </button>
        </h3>
        <p className="mt-2 text-[13px] leading-relaxed text-stone">{recipe.description}</p>
      </header>

      <div className="px-5 py-4">
        {!nutrition ? (
          <div data-testid="macros-locked">
            <p className="num mb-2 text-[12px] text-stone">
              Target: {fmtInt(targets.calories)} kcal, {Math.round(targets.protein_g)} g protein
            </p>
            <LockChip label="Sign in to see how this dish hits your target" />
          </div>
        ) : verifiable ? (
          <table className="num w-full text-[12px]" data-testid="macros">
            <caption className="sr-only">Per serving against this meal&apos;s target</caption>
            <tbody>
              <tr>
                {rows.map(([label, v, , unit, tone]) => (
                  <td key={label} className="pr-2 align-bottom">
                    <span className={`block text-[17px] font-semibold ${tone}`}>
                      {fmtInt(v)}
                      {unit && <span className="text-[12px] font-normal">{unit}</span>}
                    </span>
                    <span className="font-sans text-[11px] text-stone">{label}</span>
                  </td>
                ))}
              </tr>
              <tr>
                {rows.map(([label, , t, unit]) => (
                  <td key={label} className="pt-0.5 text-[11px] text-stone">
                    {t != null ? `of ${fmtInt(t)}${unit}` : ""}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        ) : (
          <p className="text-[12px] text-stone">Nutrition can&apos;t be verified: no data for {nutrition.unverified_ingredients.join(", ")}.</p>
        )}
        {target && check && (
          <p className={`mt-2 text-[12px] font-medium ${TONE[target.tone]}`} data-testid="target-status">
            {target.label}
            {check.explanations[0] && <span className="font-normal text-stone">. {check.explanations[0]}</span>}
          </p>
        )}
      </div>

      <div className="border-t border-line px-5 py-3">
        <button
          type="button"
          onClick={() => setCollapsibleOpen((prev) => !prev)}
          aria-expanded={collapsibleOpen}
          aria-controls={`recipe-collapsible-${recipe.id}`}
          className="flex w-full items-center justify-between rounded-md border border-line bg-canvas/50 px-3.5 py-2 text-[13px] font-medium text-ink transition-colors hover:border-line-strong hover:bg-canvas"
        >
          <span className="flex items-center gap-2">
            <span className="font-semibold">Ingredients and Method</span>
            <span className="num text-[11px] text-stone">
              ({recipe.ingredients.length} items · {recipe.steps.length} steps)
            </span>
          </span>
          <span className="flex items-center gap-1.5 text-[12px] text-stone">
            <span>{collapsibleOpen ? "Hide" : "Open"}</span>
            <ChevronDown className={`size-4 transition-transform duration-200 ${collapsibleOpen ? "rotate-180" : ""}`} />
          </span>
        </button>

        {collapsibleOpen && (
          <div id={`recipe-collapsible-${recipe.id}`} className="mt-3.5 space-y-3 motion-safe:animate-fade">
            <div className="flex items-center gap-1 rounded-md border border-line bg-canvas/60 p-1 w-fit">
              <button
                type="button"
                onClick={() => setActiveTab("all")}
                className={`rounded px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  activeTab === "all" ? "bg-surface text-ink shadow-sm" : "text-stone hover:text-ink"
                }`}
              >
                All
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("ingredients")}
                className={`rounded px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  activeTab === "ingredients" ? "bg-surface text-ink shadow-sm" : "text-stone hover:text-ink"
                }`}
              >
                Ingredients ({recipe.ingredients.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("method")}
                className={`rounded px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  activeTab === "method" ? "bg-surface text-ink shadow-sm" : "text-stone hover:text-ink"
                }`}
              >
                Method ({recipe.steps.length})
              </button>
            </div>

            <div className={`grid gap-5 ${activeTab === "all" ? "2xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]" : ""}`}>
              {(activeTab === "all" || activeTab === "ingredients") && (
                <section aria-label="Ingredients">
                  <h4 className="mb-1.5 text-[13px] font-semibold text-ink">Ingredients</h4>
                  <ul className="text-[13px]">
                    {recipe.ingredients.map((i) => (
                      <li key={i.name} className="flex gap-3 border-b border-line/70 py-1 last:border-0">
                        <span className="num w-16 shrink-0 text-right text-ink">{formatQuantity(i.quantity, i.unit)}</span>
                        <span className="min-w-0">
                          {ingredientName(i)}
                          {i.needs_shopping && <span className="ml-1.5 text-[11px] font-semibold text-terracotta-deep">to buy</span>}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {(activeTab === "all" || activeTab === "method") && (
                <section aria-label="Method">
                  <h4 className="mb-1.5 text-[13px] font-semibold text-ink">Method</h4>
                  <ol className="space-y-2 text-[13px] leading-relaxed">
                    {recipe.steps.map((s, idx) => (
                      <li key={idx} className="flex gap-2.5">
                        <span className="num w-4 shrink-0 text-right font-semibold text-terracotta-deep">{idx + 1}</span>
                        <span>{s}</span>
                      </li>
                    ))}
                  </ol>
                </section>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="mt-auto flex gap-2 border-t border-line px-5 py-3">
        <button type="button" onClick={onOpen} className={`${btnSecondary} flex-1`} data-testid="view-recipe">
          Details and swaps
        </button>
        <button type="button" onClick={onRegenerate} disabled={busy} aria-label={`Replace ${recipe.name}`} data-testid="regenerate-button" className={btnSecondary}>
          <RefreshCw className={`size-4 ${busy ? "motion-safe:animate-spin" : ""}`} /> New dish
        </button>
      </div>

      {busy && (
        <div className="absolute inset-0 grid place-items-center rounded-md bg-surface/85" role="status">
          <span className="display text-[1.3rem]">Finding another dish…</span>
        </div>
      )}
    </article>
  );
}
