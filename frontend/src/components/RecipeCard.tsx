"use client";

import Image from "next/image";
import { Heart, RefreshCw } from "lucide-react";
import { useState } from "react";
import { TARGET_LABEL, shoppingList, totalMinutes } from "@/lib/format";
import { keyIngredients } from "@/lib/grocery";
import { formatQuantity, ingredientName } from "@/lib/format";
import { recipeImage } from "@/lib/images";
import { fmtInt } from "@/lib/mealPlan";
import type { Recipe } from "@/lib/types";
import { btnSecondary } from "./controls";

const TONE = {
  good: "text-sage",
  ok: "text-ochre-ink",
  warn: "text-brick",
  muted: "text-stone",
};

/** One suggestion in single-dish mode. */
export default function RecipeCard({
  recipe,
  image,
  saved,
  busy,
  onOpen,
  onToggleSave,
  onRegenerate,
}: {
  recipe: Recipe;
  image?: string;
  saved: boolean;
  busy: boolean;
  onOpen: () => void;
  onToggleSave: () => void;
  onRegenerate: () => void;
}) {
  const [imgOk, setImgOk] = useState(true);
  const m = recipe.nutrition.per_serving;
  const verifiable = recipe.nutrition.status !== "unverifiable";
  const target = TARGET_LABEL[recipe.target_check.status];
  const shop = shoppingList(recipe);

  return (
    <article data-testid="recipe-card" data-recipe-id={recipe.id} aria-busy={busy} className="relative flex flex-col overflow-hidden rounded-md border border-line bg-surface">
      <div className="relative aspect-[4/3] bg-line/50">
        {imgOk && (
          <Image
            src={image ?? recipeImage(recipe.name, recipe.cuisine)}
            alt=""
            fill
            sizes="(min-width: 1280px) 22vw, (min-width: 640px) 45vw, 100vw"
            className="object-cover"
            onError={() => setImgOk(false)}
          />
        )}
        <button
          type="button"
          onClick={onToggleSave}
          aria-pressed={saved}
          aria-label={saved ? `Unsave ${recipe.name}` : `Save ${recipe.name}`}
          data-testid="save-button"
          className="absolute right-2.5 top-2.5 grid size-9 place-items-center rounded-full bg-surface text-ink transition-colors hover:text-terracotta-deep"
        >
          <Heart className={`size-4 ${saved ? "fill-terracotta text-terracotta" : ""}`} />
        </button>
      </div>

      <div className="flex flex-1 flex-col p-4">
        <p className="num text-[11px] text-stone">
          {recipe.cuisine}, {totalMinutes(recipe)} min, serves {recipe.servings}
        </p>
        <h3 className="mt-1">
          <button type="button" onClick={onOpen} className="display text-left text-[1.6rem] text-ink hover:underline decoration-line-strong underline-offset-4" data-testid="recipe-name">
            {recipe.name}
          </button>
        </h3>
        <p className="mt-1.5 line-clamp-2 text-[13px] leading-relaxed text-stone">{recipe.description}</p>

        <ul className="mt-3 space-y-0.5">
          {keyIngredients(recipe).map((i) => (
            <li key={i.name} className="flex gap-2 text-[12px] text-stone">
              <span className="num w-16 shrink-0 text-right text-ink">{formatQuantity(i.quantity, i.unit)}</span>
              {ingredientName(i)}
            </li>
          ))}
        </ul>

        <div className="mt-4 border-t border-line pt-3">
          {verifiable ? (
            <dl className="num grid grid-cols-4 gap-2 text-[11px]" data-testid="macros">
              <Stat label="kcal" value={fmtInt(m.calories)} className="text-ink" />
              <Stat label="protein" value={`${Math.round(m.protein_g)} g`} className="text-sage" />
              <Stat label="carbs" value={`${Math.round(m.carbs_g)} g`} className="text-ochre-ink" />
              <Stat label="fat" value={`${Math.round(m.fat_g)} g`} className="text-slate" />
            </dl>
          ) : (
            <p className="text-[12px] text-stone">Nutrition can&apos;t be verified: no data for {recipe.nutrition.unverified_ingredients.join(", ")}.</p>
          )}
          <p className={`mt-2 text-[12px] font-medium ${TONE[target.tone]}`} data-testid="target-status">
            {target.label}
            {recipe.target_check.explanations[0] && <span className="font-normal text-stone">. {recipe.target_check.explanations[0]}</span>}
          </p>
          {shop.length > 0 && <p className="mt-1.5 text-[12px] text-stone">To buy: {shop.join(", ")}</p>}
        </div>

        <div className="mt-auto flex gap-2 pt-4">
          <button type="button" onClick={onOpen} className={`${btnSecondary} flex-1`} data-testid="view-recipe">
            View recipe
          </button>
          <button type="button" onClick={onRegenerate} disabled={busy} aria-label={`Replace ${recipe.name}`} data-testid="regenerate-button" className={btnSecondary}>
            <RefreshCw className={`size-4 ${busy ? "motion-safe:animate-spin" : ""}`} /> New dish
          </button>
        </div>
      </div>

      {busy && (
        <div className="absolute inset-0 grid place-items-center bg-surface/85" role="status">
          <span className="display text-[1.3rem]">Finding another dish…</span>
        </div>
      )}
    </article>
  );
}

function Stat({ label, value, className }: { label: string; value: string; className: string }) {
  return (
    <div className="flex flex-col-reverse">
      <dt className="font-sans text-stone">{label}</dt>
      <dd className={`text-[15px] font-semibold ${className}`}>{value}</dd>
    </div>
  );
}
