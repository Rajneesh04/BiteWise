"use client";

import { ChevronDown, Trash2 } from "lucide-react";
import { useState } from "react";
import { useMacrosVisible } from "@/lib/account";
import { fmtInt } from "@/lib/mealPlan";
import type { SavedRecipe } from "@/lib/types";
import { CloseButton, SlideOver, iconBtn } from "./controls";
import RecipeDetails from "./RecipeDetails";

export default function SavedDrawer({ saved, onClose, onRemove }: { saved: SavedRecipe[]; onClose: () => void; onRemove: (id: string) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const macros = useMacrosVisible();
  return (
    <SlideOver labelledBy="saved-title" onClose={onClose} width="max-w-md" testId="saved-drawer">
      <header className="flex items-center justify-between border-b border-line px-5 py-3.5">
        <h2 id="saved-title" className="display text-[1.9rem]">
          Saved recipes
        </h2>
        <CloseButton onClick={onClose} label="Close saved recipes" />
      </header>
      <div className="flex-1 overflow-y-auto scroll-quiet p-5" tabIndex={0} role="region" aria-label="Saved recipes list">
        {saved.length === 0 ? (
          <div className="py-16 text-center">
            <p className="display text-[1.6rem]">Nothing saved yet</p>
            <p className="mx-auto mt-2 max-w-xs text-sm text-stone">Open any dish and choose Save. It stays here after you refresh.</p>
          </div>
        ) : (
          <ul className="divide-y divide-line border-y border-line">
            {saved.map(({ recipe, savedAt }) => {
              const isOpen = open === recipe.id;
              return (
                <li key={recipe.id} data-testid="saved-item">
                  <div className="flex items-center gap-2 py-3">
                    <button type="button" onClick={() => setOpen(isOpen ? null : recipe.id)} aria-expanded={isOpen} className="flex flex-1 items-center justify-between gap-2 text-left">
                      <span>
                        <span className="block font-serif text-[1.2rem] leading-tight">{recipe.name}</span>
                        <span className="num text-[11px] text-stone">
                          {macros && recipe.nutrition
                            ? `${fmtInt(recipe.nutrition.per_serving.calories)} kcal, ${Math.round(recipe.nutrition.per_serving.protein_g)} g protein, saved `
                            : "Saved "}
                          {new Date(savedAt).toLocaleDateString()}
                        </span>
                      </span>
                      <ChevronDown className={`size-4 shrink-0 text-stone transition-transform ${isOpen ? "rotate-180" : ""}`} />
                    </button>
                    <button type="button" onClick={() => onRemove(recipe.id)} aria-label={`Remove ${recipe.name}`} className={`${iconBtn} hover:text-brick`}>
                      <Trash2 className="size-4" />
                    </button>
                  </div>
                  {isOpen && (
                    <div className="pb-5">
                      <RecipeDetails recipe={recipe} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </SlideOver>
  );
}
