"use client";

import Image from "next/image";
import { ChevronDown, Clock, Heart, RefreshCw, Replace, ShieldAlert, Users } from "lucide-react";
import { useState } from "react";
import type { Recipe } from "@/lib/types";
import { TARGET_LABEL, shoppingList, totalMinutes } from "@/lib/format";
import { recipeImage } from "@/lib/images";
import Goblin from "./Goblin";
import RecipeDetails from "./RecipeDetails";

const TONE = {
  good: "bg-leaf-soft text-leaf-dark",
  ok: "bg-carrot-soft text-carrot-dark",
  warn: "bg-tomato-soft text-tomato",
  muted: "bg-cream-deep text-ink-soft",
};

export default function RecipeCard({
  recipe,
  index,
  image,
  saved,
  busy,
  dayLabel,
  onToggleSave,
  onRegenerate,
  onSwap,
}: {
  recipe: Recipe;
  index: number;
  image?: string;
  saved: boolean;
  busy: boolean;
  dayLabel?: string;
  onToggleSave: () => void;
  onRegenerate: () => void;
  onSwap: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [imgOk, setImgOk] = useState(true);
  const m = recipe.nutrition.per_serving;
  const verifiable = recipe.nutrition.status !== "unverifiable";
  const target = TARGET_LABEL[recipe.target_check.status];
  const shop = shoppingList(recipe);
  const detailsId = `details-${recipe.id}`;

  return (
    <article
      data-testid="recipe-card"
      data-recipe-id={recipe.id}
      aria-busy={busy}
      className="relative flex flex-col overflow-hidden rounded-2xl border border-line bg-paper shadow-sm transition hover:shadow-md motion-safe:animate-rise"
      style={{ animationDelay: `${index * 80}ms` }}
    >
      <div className="relative aspect-[16/9] overflow-hidden bg-gradient-to-br from-leaf-soft via-cream-deep to-carrot-soft">
        {imgOk ? (
          <Image
            src={image ?? recipeImage(recipe.name, recipe.cuisine)}
            alt=""
            fill
            sizes="(min-width: 1024px) 33vw, (min-width: 640px) 50vw, 100vw"
            className="object-cover transition duration-700 hover:scale-105"
            onError={() => setImgOk(false)}
          />
        ) : (
          <div className="grid h-full place-items-center">
            <Goblin className="size-20" />
          </div>
        )}
        <div className="absolute inset-x-0 top-0 flex items-start justify-between p-2.5">
          <div className="flex items-center gap-1.5">
            {dayLabel && (
              <span className="rounded-full bg-ink px-2.5 py-0.5 text-xs font-bold text-cream shadow-md backdrop-blur">
                {dayLabel}
              </span>
            )}
            <span className="rounded-full bg-paper/90 px-2.5 py-0.5 text-xs font-semibold text-ink shadow-sm backdrop-blur">{recipe.cuisine}</span>
          </div>
          <button
            type="button"
            onClick={onToggleSave}
            aria-pressed={saved}
            aria-label={saved ? `Unsave ${recipe.name}` : `Save ${recipe.name}`}
            data-testid="save-button"
            className={`grid size-9 place-items-center rounded-full shadow-sm backdrop-blur transition hover:scale-105 ${saved ? "bg-carrot text-white" : "bg-paper/90 text-ink"}`}
          >
            <Heart className={`size-4 ${saved ? "fill-current" : ""}`} />
          </button>
        </div>
        <div className="absolute bottom-2.5 left-2.5 flex gap-1.5 text-[11px] font-semibold">
          <span className="inline-flex items-center gap-1 rounded-full bg-ink/80 px-2 py-0.5 text-cream backdrop-blur">
            <Clock className="size-3" /> {totalMinutes(recipe)} min
          </span>
          <span className="inline-flex items-center gap-1 rounded-full bg-ink/80 px-2 py-0.5 text-cream backdrop-blur">
            <Users className="size-3" /> {recipe.servings}
          </span>
        </div>
      </div>

      <div className="flex flex-1 flex-col gap-3 p-3.5 sm:p-4">
        <div>
          <h3 className="font-display text-lg sm:text-xl font-bold leading-snug tracking-tight text-ink" data-testid="recipe-name">
            {recipe.name}
          </h3>
          {recipe.traditional_name && (
            <div className="mt-0.5 flex items-center gap-1.5 text-xs font-medium text-emerald-800">
              <span className="inline-block size-1.5 rounded-full bg-carrot"></span>
              <span>Traditional inspiration: <strong className="font-semibold text-ink">{recipe.traditional_name}</strong></span>
            </div>
          )}
          <p className="mt-1 text-xs sm:text-sm leading-relaxed text-ink-soft line-clamp-2">{recipe.description}</p>
        </div>

        <div>
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-ink-soft">Per serving · estimated</span>
            <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${TONE[target.tone]}`} data-testid="target-status">
              {target.label}
            </span>
          </div>
          {verifiable ? (
            <dl className="grid grid-cols-4 gap-1.5 text-center" data-testid="macros">
              <Macro label="kcal" value={m.calories} big />
              <Macro label="protein" value={m.protein_g} unit="g" />
              <Macro label="carbs" value={m.carbs_g} unit="g" />
              <Macro label="fat" value={m.fat_g} unit="g" />
            </dl>
          ) : (
            <p className="rounded-xl bg-cream-deep px-2.5 py-2 text-xs text-ink-soft">
              Nutrition can&apos;t be verified: no data for {recipe.nutrition.unverified_ingredients.join(", ")}.
            </p>
          )}
          {recipe.target_check.explanations[0] && <p className="mt-1.5 text-xs leading-relaxed text-ink-soft">{recipe.target_check.explanations[0]}</p>}
        </div>

        {recipe.safety.allergen_status === "uncertain" && (
          <p className="flex gap-1.5 rounded-xl bg-tomato-soft px-2.5 py-1.5 text-xs font-medium text-tomato">
            <ShieldAlert className="size-3.5 shrink-0" /> Allergen safety couldn&apos;t be fully confirmed. See details.
          </p>
        )}
        {shop.length > 0 && (
          <p className="text-xs text-ink-soft">
            <span className="font-semibold text-carrot-dark">You&apos;ll also need:</span> {shop.join(", ")}
          </p>
        )}

        <div id={detailsId} hidden={!open}>
          {open && <RecipeDetails recipe={recipe} />}
        </div>

        <div className="mt-auto grid grid-cols-2 gap-2 pt-1">
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            aria-controls={detailsId}
            className="col-span-2 inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-full bg-ink px-3.5 py-2 text-xs sm:text-sm font-semibold text-cream transition hover:bg-leaf-dark"
          >
            {open ? "Hide recipe" : "View recipe"}
            <ChevronDown className={`size-3.5 transition ${open ? "rotate-180" : ""}`} />
          </button>
          <button type="button" onClick={onSwap} disabled={busy} className="inline-flex items-center justify-center gap-1 rounded-full border border-line bg-white px-3 py-2 text-xs sm:text-sm font-semibold transition hover:border-carrot hover:text-carrot-dark disabled:opacity-50">
            <Replace className="size-3.5" /> Swap
          </button>
          <button
            type="button"
            onClick={onRegenerate}
            disabled={busy}
            aria-label={`Regenerate ${recipe.name}`}
            data-testid="regenerate-button"
            className="inline-flex items-center justify-center gap-1 rounded-full border border-line bg-white px-3 py-2 text-xs sm:text-sm font-semibold transition hover:border-leaf hover:text-leaf-dark disabled:opacity-50"
          >
            <RefreshCw className={`size-3.5 ${busy ? "animate-spin" : ""}`} /> New recipe
          </button>
        </div>
      </div>

      {busy && (
        <div className="absolute inset-0 grid place-items-center bg-paper/75 backdrop-blur-sm" role="status">
          <div className="flex flex-col items-center gap-2">
            <Goblin className="size-14 animate-wobble" mood="think" />
            <span className="font-display text-xs sm:text-sm font-semibold">Stirring up something new…</span>
          </div>
        </div>
      )}
    </article>
  );
}

function Macro({ label, value, unit = "", big = false }: { label: string; value: number; unit?: string; big?: boolean }) {
  return (
    <div className={`rounded-xl px-1 py-1.5 ${big ? "bg-leaf text-white" : "bg-cream-deep/70"}`}>
      <dt className={`text-[10px] font-semibold uppercase tracking-wider ${big ? "text-white/80" : "text-ink-soft"}`}>{label}</dt>
      <dd className="font-display text-base sm:text-lg font-semibold tabular-nums leading-tight">
        {Math.round(value)}
        {unit && <span className="text-[11px] font-medium">{unit}</span>}
      </dd>
    </div>
  );
}
