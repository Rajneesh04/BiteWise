"use client";

import Image from "next/image";
import { Heart, RefreshCw, Replace } from "lucide-react";
import { useState } from "react";
import { recipeImage } from "@/lib/images";
import { fmtInt } from "@/lib/mealPlan";
import type { NutritionTargets, Recipe } from "@/lib/types";
import { CloseButton, SlideOver, btnPrimary, btnQuiet, btnSecondary } from "./controls";
import RecipeDetails from "./RecipeDetails";

/** Slide-over with the full recipe, its numbers against the meal's target, and actions. */
export default function MealDrawer({
  context,
  recipe,
  targets,
  image,
  saved,
  swapBusy,
  onToggleSave,
  onSwapDish,
  onSwapIngredient,
  onClose,
}: {
  context: string;
  recipe: Recipe;
  targets?: NutritionTargets;
  image?: string;
  saved: boolean;
  swapBusy?: boolean;
  onToggleSave: () => void;
  onSwapDish?: () => void;
  onSwapIngredient: () => void;
  onClose: () => void;
}) {
  const [imgOk, setImgOk] = useState(true);
  const m = recipe.nutrition.per_serving;
  const rows: [string, number, number | null | undefined, string, string][] = [
    ["Calories", m.calories, targets?.calories, "kcal", "text-ink"],
    ["Protein", m.protein_g, targets?.protein_g, "g", "text-sage"],
    ["Carbs", m.carbs_g, targets?.carbs_g, "g", "text-ochre-ink"],
    ["Fat", m.fat_g, targets?.fat_g, "g", "text-slate"],
  ];
  return (
    <SlideOver labelledBy="meal-drawer-title" onClose={onClose} testId="meal-drawer">
      <div className="flex items-center justify-between border-b border-line px-5 py-3">
        <p className="text-[13px] font-medium text-stone">{context}</p>
        <CloseButton onClick={onClose} label="Close recipe" />
      </div>

      <div className="flex-1 overflow-y-auto scroll-quiet">
        {imgOk && (
          <div className="relative aspect-[16/7] bg-line/50">
            <Image src={image ?? recipeImage(recipe.name, recipe.cuisine)} alt="" fill sizes="34rem" className="object-cover" onError={() => setImgOk(false)} />
          </div>
        )}
        <div className="px-5 pb-8 pt-5 sm:px-7">
          <h2 id="meal-drawer-title" className="display text-[2.35rem] text-ink">
            {recipe.name}
          </h2>
          {recipe.traditional_name && recipe.traditional_name.toLowerCase() !== recipe.name.toLowerCase() && (
            <p className="mt-1 text-[13px] text-stone">
              After the classic <span className="font-medium text-ink">{recipe.traditional_name}</span>
            </p>
          )}
          <p className="mt-3 max-w-prose text-[14px] leading-relaxed text-stone">{recipe.description}</p>
          <dl className="num mt-4 flex flex-wrap gap-x-6 gap-y-1 text-[12px] text-stone">
            <div>
              <dt className="inline">Prep </dt>
              <dd className="inline text-ink">{recipe.prep_minutes} min</dd>
            </div>
            <div>
              <dt className="inline">Cook </dt>
              <dd className="inline text-ink">{recipe.cook_minutes} min</dd>
            </div>
            <div>
              <dt className="inline">Serves </dt>
              <dd className="inline text-ink">{recipe.servings}</dd>
            </div>
            <div>
              <dt className="inline">Cuisine </dt>
              <dd className="inline text-ink">{recipe.cuisine}</dd>
            </div>
          </dl>

          <table className="mt-5 w-full text-[13px]" data-testid="drawer-macros">
            <caption className="mb-1.5 text-left text-[12px] text-stone">Per serving, estimated{targets ? ", against this meal's target" : ""}</caption>
            <thead className="text-[11px] text-stone">
              <tr className="border-b border-ink">
                <th scope="col" className="py-1 text-left font-medium" />
                <th scope="col" className="py-1 text-right font-medium">Actual</th>
                {targets && <th scope="col" className="py-1 text-right font-medium">Target</th>}
                {targets && <th scope="col" className="py-1 text-right font-medium">Diff</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map(([label, v, t, unit, tone]) => (
                <tr key={label} className="border-b border-line">
                  <th scope="row" className={`py-1.5 text-left font-medium ${tone}`}>
                    {label}
                  </th>
                  <td className="num py-1.5 text-right">
                    {fmtInt(v)} {unit}
                  </td>
                  {targets && <td className="num py-1.5 text-right text-stone">{t != null ? `${fmtInt(t)} ${unit}` : "—"}</td>}
                  {targets && (
                    <td className="num py-1.5 text-right text-stone">
                      {t != null ? `${v - t >= 0 ? "+" : "−"}${fmtInt(Math.abs(v - t))}` : ""}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>

          <div className="mt-7">
            <RecipeDetails recipe={recipe} />
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-line bg-canvas px-5 py-3">
        {onSwapDish && (
          <button type="button" onClick={onSwapDish} disabled={swapBusy} className={btnPrimary} data-testid="drawer-swap-dish">
            <RefreshCw className={`size-4 ${swapBusy ? "motion-safe:animate-spin" : ""}`} /> {swapBusy ? "Swapping…" : "Swap dish"}
          </button>
        )}
        <button type="button" onClick={onSwapIngredient} className={btnSecondary} data-testid="drawer-swap-ingredient">
          <Replace className="size-4" /> Swap an ingredient
        </button>
        <button type="button" onClick={onToggleSave} aria-pressed={saved} data-testid="save-button" className={`${btnQuiet} ml-auto`}>
          <Heart className={`size-4 ${saved ? "fill-terracotta text-terracotta" : ""}`} /> {saved ? "Saved" : "Save"}
        </button>
      </div>
    </SlideOver>
  );
}
