"use client";

import { AlertTriangle, ShieldCheck } from "lucide-react";
import { formatQuantity, ingredientName } from "@/lib/format";
import type { Recipe } from "@/lib/types";

/** Full recipe body: exact quantities, method, fit notes, substitutions and the fine print. */
export default function RecipeDetails({ recipe }: { recipe: Recipe }) {
  const { nutrition, safety, target_check } = recipe;
  return (
    <div className="space-y-7 text-[14px]" data-testid="recipe-details">
      <section>
        <div className="mb-2 flex items-baseline justify-between">
          <h3 className="display text-[1.35rem]">Ingredients</h3>
          <span className="num text-[12px] text-stone">
            for {recipe.servings} serving{recipe.servings > 1 ? "s" : ""}
          </span>
        </div>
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
      </section>

      <section>
        <h3 className="display mb-2 text-[1.35rem]">Method</h3>
        <ol className="space-y-3">
          {recipe.steps.map((s, idx) => (
            <li key={idx} className="flex gap-3">
              <span className="num w-5 shrink-0 pt-px text-right text-[13px] font-semibold text-terracotta-deep">{idx + 1}</span>
              <span className="leading-relaxed">{s}</span>
            </li>
          ))}
        </ol>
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
        <p>
          <strong className="font-semibold text-ink">Nutrition is an estimate</strong> calculated from ingredient weights and reference tables, not lab analysis.
          {nutrition.status !== "verified" && <> Status: {nutrition.status}.</>}
        </p>
        {[...target_check.explanations, ...nutrition.notes].map((n) => (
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
