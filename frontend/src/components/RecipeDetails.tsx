"use client";

import { AlertTriangle, ChevronDown, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { useMacrosVisible } from "@/lib/account";
import { formatQuantity, ingredientName } from "@/lib/format";
import type { Recipe } from "@/lib/types";

/** Full recipe body: exact quantities, method, fit notes, substitutions and the fine print. */
export default function RecipeDetails({ recipe, macros }: { recipe: Recipe; macros?: boolean }) {
  const allowed = useMacrosVisible();
  const visible = macros ?? allowed;
  // Nutrition notes and target explanations are part of the macros feature.
  const nutrition = visible ? recipe.nutrition : null;
  const target_check = visible ? recipe.target_check : null;
  const { safety } = recipe;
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
    </div>
  );
}
