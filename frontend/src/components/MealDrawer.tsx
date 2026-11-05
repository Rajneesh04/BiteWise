"use client";

import { ChevronDown, Heart, Lock, RefreshCw, Sparkles, X } from "lucide-react";
import { useState } from "react";
import { useAccount, useMacrosVisible } from "@/lib/account";
import { REQUEST_MAX_CHARS } from "@/lib/studio";
import { deviationTone, fmtInt } from "@/lib/mealPlan";
import type { Macros, NutritionTargets, Recipe } from "@/lib/types";
import { LockChip } from "./Account";
import { CenterModal } from "./controls";
import RecipeDetails from "./RecipeDetails";

const TARGET_TONE = { ok: "text-sage", near: "text-ochre-ink", off: "text-brick" } as const;

/**
 * The dish view: a bottom sheet on phones, a centered modal on larger screens. Recipe, macros
 * against the meal's target, ingredient swaps and the dish swap.
 */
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
  /** Where the dish sits, e.g. "Monday · Breakfast". */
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
  /** Open the ingredient-swap dialog, preselected to `ingredient` when given. */
  onSwapIngredient: (ingredient?: string) => void;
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
  const wishAllowed = can("special_requests");
  const ingredientSwapAllowed = can("ingredient_swaps");
  const wish = wishAllowed && swapText.trim();
  const minutes = recipe.prep_minutes + recipe.cook_minutes;

  return (
    <CenterModal sheet labelledBy="meal-drawer-title" onClose={onClose} testId="meal-drawer" width="max-w-2xl">
      <div data-sheet-grip className="flex shrink-0 items-start gap-2 px-4 pb-1 pt-2 max-lg:touch-none sm:px-6 lg:pt-6">
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-bold uppercase tracking-[0.06em] text-ochre-ink" data-testid="drawer-context">
            {context}
          </p>
          <h2 id="meal-drawer-title" className="display mt-1 text-[2rem] leading-[1.05] text-ink sm:text-[2.25rem]">
            {recipe.name}
          </h2>
          <p className="mt-1.5 text-[13px] text-stone" data-testid="drawer-meta">
            {minutes} min · Serves {recipe.servings} · {recipe.cuisine}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close recipe"
          className="grid size-11 shrink-0 place-items-center rounded-full border border-line bg-surface text-ink transition-colors hover:border-ink"
        >
          <X aria-hidden className="size-[18px]" />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto scroll-quiet focus-visible:outline-2" tabIndex={0} role="region" aria-label="Recipe">
        <div className="px-4 pb-7 pt-2 sm:px-6">
          {recipe.traditional_name && recipe.traditional_name.toLowerCase() !== recipe.name.toLowerCase() && (
            <p className="text-[13px] text-stone">
              After the classic <span className="font-medium text-ink">{recipe.traditional_name}</span>
            </p>
          )}
          <p className="mt-1 max-w-prose text-[14px] leading-relaxed text-stone">{recipe.description}</p>

          {!m ? (
            <div className="mt-4 rounded-[14px] border border-dashed border-line-strong bg-surface/60 p-3.5" data-testid="drawer-macros-locked">
              <p className="mb-2 text-[12px] text-stone">
                Per serving{targets ? `, against this meal's target of ${fmtInt(targets.calories)} kcal and ${Math.round(targets.protein_g)} g protein` : ""}
              </p>
              <LockChip label="Sign in to see how this dish hits your targets" />
            </div>
          ) : (
            <>
              <dl className="mt-4 grid grid-cols-4 rounded-[14px] border border-line bg-surface" data-testid="drawer-macros">
                {(
                  [
                    ["kcal", fmtInt(m.calories)],
                    ["protein", `${Math.round(m.protein_g)} g`],
                    ["carbs", `${Math.round(m.carbs_g)} g`],
                    ["fat", `${Math.round(m.fat_g)} g`],
                  ] as const
                ).map(([k, v], i) => (
                  <div key={k} className={`flex flex-col-reverse px-1 py-2.5 text-center ${i ? "border-l border-line" : ""}`} data-testid={`drawer-macro-${k}`}>
                    <dt className="text-[11px] text-stone">{k}</dt>
                    <dd className="num text-[17px] font-medium text-ink">{v}</dd>
                  </div>
                ))}
              </dl>
              <TargetLine m={m} targets={targets} />
            </>
          )}

          <div className="mt-5">
            <RecipeDetails
              recipe={recipe}
              macros={macros}
              layout="tabs"
              swap={{ onSwap: (ingredient) => gate("ingredient_swaps") && onSwapIngredient(ingredient), locked: !ingredientSwapAllowed }}
            />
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
          onSubmit={() => !swapBusy && onSwapDish(wish || undefined)}
        />
      )}

      <div className="flex shrink-0 items-center gap-2.5 border-t border-line bg-canvas px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3 sm:px-6">
        <button
          type="button"
          onClick={onToggleSave}
          aria-pressed={saved}
          aria-label={saved ? "Saved" : "Save dish"}
          title={saved ? "Saved" : "Save dish"}
          data-testid="save-button"
          className="grid h-[52px] w-14 shrink-0 place-items-center rounded-[14px] border border-line-strong bg-surface text-terracotta-deep transition-colors hover:border-ink"
        >
          <Heart aria-hidden className={`size-[22px] ${saved ? "fill-terracotta" : ""}`} />
        </button>
        {onSwapDish && (
          <button
            type="submit"
            form="swap-form"
            disabled={swapBusy}
            className="inline-flex h-[52px] flex-1 items-center justify-center gap-2 rounded-[14px] bg-ink text-[15px] font-bold text-canvas transition-colors hover:bg-[#33312c] disabled:cursor-not-allowed disabled:opacity-50"
            data-testid="drawer-swap-dish"
          >
            {wish ? <Sparkles aria-hidden className="size-[18px]" /> : <RefreshCw aria-hidden className={`size-[18px] ${swapBusy ? "motion-safe:animate-spin" : ""}`} />}
            {swapBusy ? "Swapping…" : wish ? "Swap for this" : "Swap dish"}
          </button>
        )}
      </div>
    </CenterModal>
  );
}

/** One line on how the dish compares with this meal's share of the daily target. */
function TargetLine({ m, targets }: { m: Macros; targets?: NutritionTargets }) {
  if (!targets || targets.calories <= 0) return <p className="mt-2 text-[12px] text-stone">Per serving, estimated</p>;
  const pct = ((m.calories - targets.calories) / targets.calories) * 100;
  const tone = deviationTone(m.calories, targets.calories);
  const goal = `this meal's ${fmtInt(targets.calories)} kcal target`;
  const text =
    Math.abs(pct) < 1 ? `On ${goal}` : tone === "ok" ? `Within ${Math.ceil(Math.abs(pct))}% of ${goal}` : `${Math.round(Math.abs(pct))}% ${pct > 0 ? "over" : "under"} ${goal}`;
  return (
    <p className={`mt-2 text-[12px] ${TARGET_TONE[tone]}`} data-testid="drawer-target">
      {text} · per serving, estimated
    </p>
  );
}

/**
 * Optional wish for the replacement. The footer's Swap button submits this form, so whatever is
 * typed here is always used; with nothing typed it's a plain swap. On phones the field folds away
 * behind a small toggle.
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
  const [open, setOpen] = useState(false);
  const shown = open || value.length > 0;
  return (
    <form
      id="swap-form"
      className="shrink-0 border-t border-line bg-canvas px-4 py-2 sm:px-6 lg:bg-surface lg:py-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
      data-testid="swap-for"
    >
      {locked ? (
        <button type="button" onClick={onLocked} className="flex min-h-11 items-center gap-1.5 text-[12px] font-medium text-stone hover:text-ink" data-testid="swap-request-locked">
          <Lock aria-hidden className="size-3.5" /> Sign in to ask for something specific instead
        </button>
      ) : (
        <>
          {!shown && (
            <button
              type="button"
              onClick={() => {
                setOpen(true);
                requestAnimationFrame(() => document.getElementById("swap-request")?.focus());
              }}
              aria-expanded={false}
              aria-controls="swap-request-field"
              className="flex min-h-11 w-full items-center justify-between gap-2 text-[13px] font-medium text-stone hover:text-ink lg:hidden"
              data-testid="swap-request-toggle"
            >
              Swap for something specific
              <ChevronDown aria-hidden className="size-4" />
            </button>
          )}
          <div id="swap-request-field" className={shown ? "py-1 lg:py-0" : "max-lg:hidden"}>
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
              className="mt-1.5 w-full rounded-md border border-line-strong bg-surface px-3 py-2.5 text-[16px] text-ink placeholder:text-stone focus:border-ink focus:outline-none lg:bg-canvas lg:py-2 lg:text-[14px]"
            />
          </div>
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
