"use client";

import { AlertTriangle, ShieldCheck, ShoppingBasket } from "lucide-react";
import type { Recipe } from "@/lib/types";
import { ingredientLine } from "@/lib/format";

/** Full recipe body: ingredients, steps, substitutions and the fine print. */
export default function RecipeDetails({ recipe }: { recipe: Recipe }) {
  const { nutrition, safety, target_check } = recipe;
  return (
    <div className="space-y-5 text-sm" data-testid="recipe-details">
      {recipe.traditional_name && (
        <div className="rounded-xl border border-leaf/30 bg-leaf-soft/60 px-3.5 py-2 text-xs font-medium text-leaf-dark">
          🥘 Authentic culinary inspiration: <strong className="font-semibold text-ink">{recipe.traditional_name}</strong>
        </div>
      )}
      <div>
        <h4 className="mb-2 font-display text-base font-semibold">
          Ingredients <span className="font-sans text-xs font-normal text-ink-soft">for {recipe.servings} serving{recipe.servings > 1 ? "s" : ""}</span>
        </h4>
        <ul className="divide-y divide-line/70 rounded-2xl border border-line bg-white/70">
          {recipe.ingredients.map((i) => (
            <li key={i.name} className="flex items-center justify-between gap-3 px-3 py-2">
              <span>{ingredientLine(i)}</span>
              {i.needs_shopping ? (
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-carrot-soft px-2 py-0.5 text-[11px] font-semibold text-carrot-dark">
                  <ShoppingBasket className="size-3" /> need
                </span>
              ) : i.pantry_staple ? (
                <span className="shrink-0 text-[11px] text-ink-soft">pantry</span>
              ) : null}
            </li>
          ))}
        </ul>
      </div>

      <div>
        <h4 className="mb-2 font-display text-base font-semibold">Method</h4>
        <ol className="space-y-2">
          {recipe.steps.map((s, idx) => (
            <li key={idx} className="flex gap-3">
              <span className="grid size-6 shrink-0 place-items-center rounded-full bg-leaf text-xs font-bold text-white">{idx + 1}</span>
              <span className="pt-0.5 leading-relaxed">{s}</span>
            </li>
          ))}
        </ol>
      </div>

      {recipe.match_reasons.length > 0 && (
        <div>
          <h4 className="mb-2 font-display text-base font-semibold">Why it fits</h4>
          <ul className="list-disc space-y-1 pl-5 text-ink-soft">
            {recipe.match_reasons.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </div>
      )}

      {recipe.substitutions.length > 0 && (
        <div>
          <h4 className="mb-2 font-display text-base font-semibold">Handy swaps</h4>
          <ul className="space-y-1 text-ink-soft">
            {recipe.substitutions.map((s) => (
              <li key={`${s.ingredient}-${s.alternative}`}>
                <span className="font-medium text-ink">{s.ingredient}</span> → <span className="font-medium text-ink">{s.alternative}</span>
                {s.note && <> · {s.note}</>}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="space-y-2 rounded-2xl bg-cream-deep/60 p-3 text-xs leading-relaxed text-ink-soft">
        <p>
          <strong className="text-ink">Nutrition is an estimate</strong> calculated from ingredient quantities and reference tables, not lab analysis.
          {nutrition.status !== "verified" && <> Status: {nutrition.status}.</>}
        </p>
        {[...target_check.explanations, ...nutrition.notes].map((n) => (
          <p key={n} className="flex gap-1.5">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-carrot" />
            {n}
          </p>
        ))}
        {safety.notes.map((n) => (
          <p key={n} className="flex gap-1.5">
            {safety.allergen_status === "uncertain" ? <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-tomato" /> : <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-leaf" />}
            {n}
          </p>
        ))}
      </div>
    </div>
  );
}
