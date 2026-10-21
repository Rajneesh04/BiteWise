"use client";

import { ChevronDown, Heart, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { SavedRecipe } from "@/lib/types";
import Goblin from "./Goblin";
import RecipeDetails from "./RecipeDetails";

export default function SavedDrawer({ saved, onClose, onRemove }: { saved: SavedRecipe[]; onClose: () => void; onRemove: (id: string) => void }) {
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-ink/40 backdrop-blur-sm" onClick={onClose}>
      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby="saved-title"
        data-testid="saved-drawer"
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-md flex-col bg-paper shadow-[var(--shadow-lift)] motion-safe:animate-rise"
      >
        <header className="flex items-center justify-between border-b border-line p-5">
          <h2 id="saved-title" className="flex items-center gap-2 font-display text-2xl font-semibold">
            <Heart className="size-5 fill-carrot text-carrot" /> Saved recipes
          </h2>
          <button type="button" onClick={onClose} aria-label="Close saved recipes" className="grid size-9 place-items-center rounded-full hover:bg-cream-deep">
            <X className="size-5" />
          </button>
        </header>
        <div className="flex-1 overflow-y-auto p-5">
          {saved.length === 0 ? (
            <div className="flex flex-col items-center gap-3 py-16 text-center">
              <Goblin className="size-20" mood="think" />
              <p className="font-display text-lg font-semibold">Nothing saved yet</p>
              <p className="max-w-xs text-sm text-ink-soft">Tap the heart on any recipe and it&apos;ll wait here, even after you refresh.</p>
            </div>
          ) : (
            <ul className="space-y-3">
              {saved.map(({ recipe, savedAt }) => {
                const isOpen = open === recipe.id;
                return (
                  <li key={recipe.id} className="rounded-2xl border border-line bg-white" data-testid="saved-item">
                    <div className="flex items-center gap-2 p-4">
                      <button type="button" onClick={() => setOpen(isOpen ? null : recipe.id)} aria-expanded={isOpen} className="flex flex-1 items-center justify-between gap-2 text-left">
                        <span>
                          <span className="block font-display text-lg font-semibold leading-tight">{recipe.name}</span>
                          <span className="text-xs text-ink-soft">
                            {Math.round(recipe.nutrition.per_serving.calories)} kcal · {Math.round(recipe.nutrition.per_serving.protein_g)} g protein · saved{" "}
                            {new Date(savedAt).toLocaleDateString()}
                          </span>
                        </span>
                        <ChevronDown className={`size-4 shrink-0 transition ${isOpen ? "rotate-180" : ""}`} />
                      </button>
                      <button type="button" onClick={() => onRemove(recipe.id)} aria-label={`Remove ${recipe.name}`} className="grid size-9 shrink-0 place-items-center rounded-full text-ink-soft hover:bg-tomato-soft hover:text-tomato">
                        <Trash2 className="size-4" />
                      </button>
                    </div>
                    {isOpen && (
                      <div className="border-t border-line p-4">
                        <RecipeDetails recipe={recipe} />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>
    </div>
  );
}
