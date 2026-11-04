"use client";

import { Heart, Lock, RefreshCw, Replace, Sparkles } from "lucide-react";
import { useState } from "react";
import { useAccount, useMacrosVisible } from "@/lib/account";
import { REQUEST_MAX_CHARS } from "@/lib/studio";
import { fmtInt } from "@/lib/mealPlan";
import type { NutritionTargets, Recipe } from "@/lib/types";
import { LockChip } from "./Account";
import { CloseButton, CenterModal, btnPrimary, btnQuiet, btnSecondary } from "./controls";
import RecipeDetails from "./RecipeDetails";

/** Centered round-edge modal popup with the full recipe, macro targets, and actions. */
export default function MealDrawer({
  context,
  recipe,
  targets,
  locked,
  saved,
  swapBusy,
  swapError,
  onToggleSave,
  onSwapDish,
  onSwapIngredient,
  onClose,
}: {
  context: string;
  recipe: Recipe;
  targets?: NutritionTargets;
  /** `locked` of the plan or menu the recipe belongs to. */
  locked?: string[];
  saved: boolean;
  swapBusy?: boolean;
  /** Why the last swap failed, if it did. */
  swapError?: string;
  onToggleSave: () => void;
  /** Swap the dish; `request` steers the replacement ("something with paneer"). */
  onSwapDish?: (request?: string) => void;
  onSwapIngredient: () => void;
  onClose: () => void;
}) {
  const [swapText, setSwapText] = useState("");
  // Clear the wish once the dish has been swapped (adjusting state during render, not in an effect).
  const [textFor, setTextFor] = useState(recipe.id);
  if (textFor !== recipe.id) {
    setTextFor(recipe.id);
    setSwapText("");
  }
  const { can, gate } = useAccount();
  const macros = useMacrosVisible(locked);
  const m = macros ? (recipe.nutrition?.per_serving ?? null) : null;
  const rows: [string, number, number | null | undefined, string, string][] = m
    ? [
        ["Calories", m.calories, targets?.calories, "kcal", "text-ink"],
        ["Protein", m.protein_g, targets?.protein_g, "g", "text-sage"],
        ["Carbs", m.carbs_g, targets?.carbs_g, "g", "text-ochre-ink"],
        ["Fat", m.fat_g, targets?.fat_g, "g", "text-slate"],
      ]
    : [];
  const wishAllowed = can("special_requests");
  const ingredientSwapAllowed = can("ingredient_swaps");
  return (
    <CenterModal labelledBy="meal-drawer-title" onClose={onClose} testId="meal-drawer" width="max-w-2xl">
      <div className="flex items-center justify-between border-b border-line px-5 py-3 sm:px-6">
        <p className="text-[13px] font-medium text-stone">{context}</p>
        <CloseButton onClick={onClose} label="Close recipe" />
      </div>

      <div className="flex-1 overflow-y-auto scroll-quiet focus-visible:outline-2" tabIndex={0} role="region" aria-label="Recipe">
        <div className="px-5 pb-7 pt-5 sm:px-7">
          <h2 id="meal-drawer-title" className="display text-[2rem] sm:text-[2.35rem] text-ink leading-tight">
            {recipe.name}
          </h2>
          {recipe.traditional_name && recipe.traditional_name.toLowerCase() !== recipe.name.toLowerCase() && (
            <p className="mt-1 text-[13px] text-stone">
              After the classic <span className="font-medium text-ink">{recipe.traditional_name}</span>
            </p>
          )}
          <p className="mt-2.5 max-w-prose text-[14px] leading-relaxed text-stone">{recipe.description}</p>
          <dl className="num mt-3.5 flex flex-wrap gap-x-5 gap-y-1 text-[12px] text-stone">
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

          {!m ? (
            <div className="mt-5 rounded-md border border-dashed border-line-strong bg-canvas/60 p-3.5" data-testid="drawer-macros-locked">
              <p className="mb-2 text-[12px] text-stone">
                Per serving{targets ? `, against this meal's target of ${fmtInt(targets.calories)} kcal and ${Math.round(targets.protein_g)} g protein` : ""}
              </p>
              <LockChip label="Sign in to see how this dish hits your targets" />
            </div>
          ) : (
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
          )}

          <div className="mt-6 border-t border-line pt-5">
            <RecipeDetails recipe={recipe} macros={macros} />
          </div>
        </div>
      </div>

      {onSwapDish && (
        <SwapRequest
          value={wishAllowed ? swapText : ""}
          onChange={setSwapText}
          error={swapError}
          locked={!wishAllowed}
          onLocked={() => gate("special_requests")}
          onSubmit={() => !swapBusy && onSwapDish((wishAllowed && swapText.trim()) || undefined)}
        />
      )}

      <div className="flex flex-wrap items-center gap-2 border-t border-line bg-canvas px-5 py-3 sm:px-6">
        {onSwapDish && (
          <button type="submit" form="swap-form" disabled={swapBusy} className={btnPrimary} data-testid="drawer-swap-dish">
            {wishAllowed && swapText.trim() ? <Sparkles className="size-4" /> : <RefreshCw className={`size-4 ${swapBusy ? "motion-safe:animate-spin" : ""}`} />}{" "}
            {swapBusy ? "Swapping…" : wishAllowed && swapText.trim() ? "Swap for this" : "Swap dish"}
          </button>
        )}
        <button
          type="button"
          onClick={() => gate("ingredient_swaps") && onSwapIngredient()}
          data-locked={!ingredientSwapAllowed ? "true" : undefined}
          className={btnSecondary}
          data-testid="drawer-swap-ingredient"
        >
          {ingredientSwapAllowed ? <Replace className="size-4" /> : <Lock className="size-4" aria-hidden />} Swap an ingredient
          {!ingredientSwapAllowed && <span className="sr-only">, sign in required</span>}
        </button>
        <button type="button" onClick={onToggleSave} aria-pressed={saved} data-testid="save-button" className={`${btnQuiet} ml-auto`}>
          <Heart className={`size-4 ${saved ? "fill-terracotta text-terracotta" : ""}`} /> {saved ? "Saved" : "Save"}
        </button>
      </div>
    </CenterModal>
  );
}

/**
 * Optional wish for the replacement. The footer's Swap button submits this form, so whatever is
 * typed here is always used; with nothing typed it's a plain swap.
 */
function SwapRequest({
  value,
  onChange,
  error,
  locked,
  onLocked,
  onSubmit,
}: {
  value: string;
  onChange: (v: string) => void;
  error?: string;
  locked: boolean;
  onLocked: () => void;
  onSubmit: () => void;
}) {
  return (
    <form
      id="swap-form"
      className="border-t border-line bg-surface px-5 py-3 sm:px-6"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
      data-testid="swap-for"
    >
      {locked ? (
        <button type="button" onClick={onLocked} className="flex items-center gap-1.5 text-[12px] font-medium text-stone hover:text-ink" data-testid="swap-request-locked">
          <Lock aria-hidden className="size-3.5" /> Sign in to ask for something specific instead
        </button>
      ) : (
        <>
      <label htmlFor="swap-request" className="text-[12px] font-medium text-stone">
        Want something specific instead? <span className="font-normal">(optional)</span>
      </label>
      <input
        id="swap-request"
        data-testid="swap-request-input"
        value={value}
        maxLength={REQUEST_MAX_CHARS}
        onChange={(e) => onChange(e.target.value)}
        placeholder="e.g. Masala Dosa, or something with paneer"
        className="mt-1.5 w-full rounded-md border border-line-strong bg-canvas px-3 py-2 text-[14px] text-ink placeholder:text-stone/80 focus:border-ink focus:outline-none"
      />
        </>
      )}
      {error && (
        <p className="mt-2 text-[12px] text-brick" role="alert" data-testid="swap-error">
          {error}
        </p>
      )}
    </form>
  );
}
