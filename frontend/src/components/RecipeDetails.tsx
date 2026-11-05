"use client";

import { AlertTriangle, ChevronDown, Lock, Replace, ShieldCheck } from "lucide-react";
import { useId, useState, type KeyboardEvent } from "react";
import { useMacrosVisible } from "@/lib/account";
import { formatQuantity, ingredientLine, ingredientName } from "@/lib/format";
import type { Recipe } from "@/lib/types";

/** Ingredient swaps offered by the dish sheet's tabbed layout. */
export interface IngredientSwapProps {
  /** Opens the swap dialog, preselected to `ingredient` when given. */
  onSwap: (ingredient?: string) => void;
  /** Not on this tier: the buttons show a lock (and `onSwap` is expected to open the sign-in prompt). */
  locked?: boolean;
}

/**
 * Full recipe body: exact quantities, method, fit notes, substitutions and the fine print.
 * `layout="tabs"` (the dish sheet) puts ingredients and method under tabs, with a Swap button per ingredient.
 */
export default function RecipeDetails({
  recipe,
  macros,
  layout = "sections",
  swap,
}: {
  recipe: Recipe;
  macros?: boolean;
  layout?: "sections" | "tabs";
  swap?: IngredientSwapProps;
}) {
  const allowed = useMacrosVisible();
  const visible = macros ?? allowed;
  if (layout === "tabs") return <TabbedDetails recipe={recipe} macros={visible} swap={swap} />;
  return <SectionDetails recipe={recipe} macros={visible} />;
}

function SectionDetails({ recipe, macros }: { recipe: Recipe; macros: boolean }) {
  const [ingredientsOpen, setIngredientsOpen] = useState(true);
  const [methodOpen, setMethodOpen] = useState(true);

  return (
    <div className="space-y-6 text-[14px]" data-testid="recipe-details">
      <section className="rounded-md border border-line bg-surface/80 overflow-hidden">
        <button
          type="button"
          onClick={() => setIngredientsOpen((o) => !o)}
          aria-expanded={ingredientsOpen}
          className="flex w-full items-center justify-between px-4 py-2.5 text-left transition-colors hover:bg-canvas/60"
        >
          <div className="flex items-baseline gap-2">
            <h3 className="display text-[1.25rem] text-ink">Ingredients</h3>
            <span className="num text-[12px] text-stone">
              ({recipe.ingredients.length} items for {recipe.servings} serving{recipe.servings > 1 ? "s" : ""})
            </span>
          </div>
          <ChevronDown className={`size-4 text-stone transition-transform duration-200 ${ingredientsOpen ? "rotate-180" : ""}`} />
        </button>
        {ingredientsOpen && (
          <div className="border-t border-line px-4 py-2">
            <table className="w-full text-[13px]">
              <tbody>
                {recipe.ingredients.map((i) => (
                  <tr key={i.name} className="border-b border-line last:border-0">
                    <td className="num w-[6.5rem] py-1.5 pr-3 text-right align-top text-ink">{formatQuantity(i.quantity, i.unit)}</td>
                    <td className="py-1.5 align-top">
                      {ingredientName(i)}
                      {i.needs_shopping && <span className="ml-2 text-[11px] font-semibold text-terracotta-deep">to buy</span>}
                      {!i.needs_shopping && i.pantry_staple && <span className="ml-2 text-[11px] text-stone">pantry</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="rounded-md border border-line bg-surface/80 overflow-hidden">
        <button
          type="button"
          onClick={() => setMethodOpen((o) => !o)}
          aria-expanded={methodOpen}
          className="flex w-full items-center justify-between px-4 py-2.5 text-left transition-colors hover:bg-canvas/60"
        >
          <div className="flex items-baseline gap-2">
            <h3 className="display text-[1.25rem] text-ink">Method</h3>
            <span className="num text-[12px] text-stone">
              ({recipe.steps.length} step{recipe.steps.length > 1 ? "s" : ""})
            </span>
          </div>
          <ChevronDown className={`size-4 text-stone transition-transform duration-200 ${methodOpen ? "rotate-180" : ""}`} />
        </button>
        {methodOpen && (
          <div className="border-t border-line px-4 py-3">
            <ol className="space-y-3">
              {recipe.steps.map((s, idx) => (
                <li key={idx} className="flex gap-3">
                  <span className="num w-5 shrink-0 pt-px text-right text-[13px] font-semibold text-terracotta-deep">{idx + 1}</span>
                  <span className="leading-relaxed">{s}</span>
                </li>
              ))}
            </ol>
          </div>
        )}
      </section>

      <Extras recipe={recipe} macros={macros} />
    </div>
  );
}

/** Why it fits, handy swaps and the fine print: shared by both layouts. */
function Extras({ recipe, macros }: { recipe: Recipe; macros: boolean }) {
  // Nutrition notes and target explanations are part of the macros feature.
  const nutrition = macros ? recipe.nutrition : null;
  const target_check = macros ? recipe.target_check : null;
  const { safety } = recipe;
  return (
    <>
      {recipe.match_reasons.length > 0 && (
        <section>
          <h3 className="display mb-2 text-[1.35rem]">Why it fits</h3>
          <ul className="list-disc space-y-1 pl-5 text-stone marker:text-line-strong">
            {recipe.match_reasons.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </section>
      )}

      {recipe.substitutions.length > 0 && (
        <section>
          <h3 className="display mb-2 text-[1.35rem]">Handy swaps</h3>
          <ul className="space-y-1 text-stone">
            {recipe.substitutions.map((s) => (
              <li key={`${s.ingredient}-${s.alternative}`}>
                <span className="font-medium text-ink">{s.ingredient}</span> for <span className="font-medium text-ink">{s.alternative}</span>
                {s.note && <>: {s.note}</>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="space-y-2 border-t border-line pt-4 text-[12px] leading-relaxed text-stone">
        {nutrition && (
          <p>
            <strong className="font-semibold text-ink">Nutrition is an estimate</strong> calculated from ingredient weights and reference tables, not lab analysis.
            {nutrition.status !== "verified" && <> Status: {nutrition.status}.</>}
          </p>
        )}
        {[...(target_check?.explanations ?? []), ...(nutrition?.notes ?? [])].map((n) => (
          <p key={n} className="flex gap-1.5">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-ochre-ink" aria-hidden />
            {n}
          </p>
        ))}
        {safety.notes.map((n) => (
          <p key={n} className="flex gap-1.5">
            {safety.allergen_status === "uncertain" ? (
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-brick" aria-hidden />
            ) : (
              <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-sage" aria-hidden />
            )}
            {n}
          </p>
        ))}
      </section>
    </>
  );
}

function TabbedDetails({ recipe, macros, swap }: { recipe: Recipe; macros: boolean; swap?: IngredientSwapProps }) {
  const [tab, setTab] = useState<"ingredients" | "method">("ingredients");
  const id = useId();
  const main = recipe.ingredients.filter((i) => !i.pantry_staple);
  const staples = recipe.ingredients.filter((i) => i.pantry_staple);
  const tabs = [
    ["ingredients", "Ingredients"],
    ["method", `Method · ${recipe.steps.length} step${recipe.steps.length === 1 ? "" : "s"}`],
  ] as const;
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const next = tab === "ingredients" ? "method" : "ingredients";
    setTab(next);
    document.getElementById(`${id}-tab-${next}`)?.focus();
  };
  return (
    <div className="space-y-6 text-[14px]" data-testid="recipe-details">
      <div>
        <div role="tablist" aria-label="Recipe" onKeyDown={onKey} className="flex gap-5 border-b border-line">
          {tabs.map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="tab"
              id={`${id}-tab-${value}`}
              aria-selected={tab === value}
              aria-controls={`${id}-panel-${value}`}
              tabIndex={tab === value ? 0 : -1}
              onClick={() => setTab(value)}
              data-testid={`recipe-tab-${value}`}
              className={`-mb-px h-11 border-b-2 text-[14px] transition-colors ${tab === value ? "border-ink font-semibold text-ink" : "border-transparent font-medium text-stone hover:text-ink"}`}
            >
              {label}
            </button>
          ))}
        </div>

        <div role="tabpanel" id={`${id}-panel-ingredients`} aria-labelledby={`${id}-tab-ingredients`} hidden={tab !== "ingredients"} data-testid="recipe-ingredients">
          <div className="flex min-h-11 items-center justify-between gap-3 border-b border-line">
            <span className="num text-[12px] text-stone">
              For {recipe.servings} serving{recipe.servings > 1 ? "s" : ""}
            </span>
            {swap && (
              <button
                type="button"
                onClick={() => swap.onSwap()}
                data-locked={swap.locked ? "true" : undefined}
                data-testid="drawer-swap-ingredient"
                className="-mr-2 inline-flex h-11 items-center gap-1.5 rounded-md px-2 text-[13px] font-medium text-stone hover:text-ink"
              >
                {swap.locked ? <Lock aria-hidden className="size-3.5" /> : <Replace aria-hidden className="size-3.5" />} Swap an ingredient
                {swap.locked && <span className="sr-only">, sign in required</span>}
              </button>
            )}
          </div>
          <ul>
            {main.map((i) => (
              <li key={i.name} className="flex min-h-12 items-center gap-3 border-b border-line" data-testid="ingredient-row">
                <span className="num w-16 shrink-0 text-[13px] text-ink">{formatQuantity(i.quantity, i.unit)}</span>
                <span className="min-w-0 flex-1 py-2 text-[15px] leading-snug text-ink">
                  {ingredientName(i)}
                  {i.needs_shopping && <span className="ml-2 whitespace-nowrap text-[11px] font-semibold text-terracotta-deep">to buy</span>}
                </span>
                {swap && (
                  <button
                    type="button"
                    onClick={() => swap.onSwap(i.name)}
                    aria-label={`Swap ${ingredientName(i)}${swap.locked ? ", sign in required" : ""}`}
                    data-testid="ingredient-swap"
                    data-ingredient={i.name}
                    className="group -mr-1 grid h-11 shrink-0 place-items-center px-1"
                  >
                    <span className="inline-flex h-9 items-center gap-1 rounded-full border border-line-strong bg-surface px-2.5 text-[12px] font-medium text-ink transition-colors group-hover:border-ink">
                      {swap.locked && <Lock aria-hidden className="size-3" />}
                      Swap
                    </span>
                  </button>
                )}
              </li>
            ))}
            {staples.length > 0 && (
              <li className="py-3 text-[13px] leading-relaxed text-stone" data-testid="pantry-staples">
                Plus from your pantry: {staples.map(ingredientLine).join(", ")}
              </li>
            )}
          </ul>
        </div>

        <div role="tabpanel" id={`${id}-panel-method`} aria-labelledby={`${id}-tab-method`} hidden={tab !== "method"} data-testid="recipe-method">
          <ol className="space-y-3 pt-4">
            {recipe.steps.map((s, idx) => (
              <li key={idx} className="flex gap-3">
                <span className="num w-5 shrink-0 pt-px text-right text-[13px] font-semibold text-terracotta-deep">{idx + 1}</span>
                <span className="leading-relaxed">{s}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>

      <Extras recipe={recipe} macros={macros} />
    </div>
  );
}
