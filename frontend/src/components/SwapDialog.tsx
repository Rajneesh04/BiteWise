"use client";

import { ArrowLeft, ArrowRight, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { ingredientLine } from "@/lib/format";
import type { Preferences, Recipe, SubstituteOption } from "@/lib/types";
import Goblin from "./Goblin";

type Phase = { kind: "pick" } | { kind: "loading"; ingredient: string } | { kind: "options"; ingredient: string; options: SubstituteOption[] } | { kind: "error"; ingredient: string; message: string };

export default function SwapDialog({
  recipe,
  prefs,
  onClose,
  onSwapped,
}: {
  recipe: Recipe;
  prefs: Preferences;
  onClose: () => void;
  onSwapped: (updated: Recipe, from: string, to: string) => void;
}) {
  const [phase, setPhase] = useState<Phase>({ kind: "pick" });
  const [applying, setApplying] = useState<string | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    dialogRef.current?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const load = async (ingredient: string) => {
    setApplyError(null);
    setPhase({ kind: "loading", ingredient });
    try {
      const res = await api.substitutions(recipe, ingredient, prefs);
      setPhase({ kind: "options", ingredient, options: res.options });
    } catch (e) {
      setPhase({ kind: "error", ingredient, message: e instanceof ApiError ? e.message : "Couldn't fetch substitutes." });
    }
  };

  const apply = async (ingredient: string, o: SubstituteOption) => {
    setApplying(o.name);
    setApplyError(null);
    try {
      const updated = await api.swap(recipe, ingredient, { name: o.name, quantity: o.quantity, unit: o.unit }, prefs);
      onSwapped(updated, ingredient, o.name);
    } catch (e) {
      setApplyError(e instanceof ApiError ? e.message : "Swap failed.");
    } finally {
      setApplying(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-ink/40 backdrop-blur-sm sm:items-center sm:p-6" onClick={onClose}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="swap-title"
        onClick={(e) => e.stopPropagation()}
        className="max-h-[88vh] w-full max-w-lg overflow-y-auto rounded-t-[2rem] bg-paper p-6 shadow-[var(--shadow-lift)] outline-none motion-safe:animate-rise sm:rounded-[2rem]"
      >
        <div className="mb-4 flex items-start justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-carrot-dark">Swap an ingredient</p>
            <h2 id="swap-title" className="font-display text-2xl font-semibold leading-tight">
              {recipe.name}
            </h2>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="grid size-9 shrink-0 place-items-center rounded-full hover:bg-cream-deep">
            <X className="size-5" />
          </button>
        </div>

        {phase.kind === "pick" && (
          <>
            <p className="mb-3 text-sm text-ink-soft">Which ingredient should the goblin replace?</p>
            <ul className="grid gap-2">
              {recipe.ingredients.map((i) => (
                <li key={i.name}>
                  <button
                    type="button"
                    data-testid="swap-pick"
                    onClick={() => load(i.name)}
                    className="flex w-full items-center justify-between rounded-2xl border border-line bg-white px-4 py-3 text-left text-sm font-medium transition hover:border-carrot hover:bg-carrot-soft/40"
                  >
                    {ingredientLine(i)}
                    <ArrowRight className="size-4 text-ink-soft" />
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}

        {phase.kind === "loading" && (
          <div className="flex flex-col items-center gap-3 py-10" role="status">
            <Goblin className="size-16 animate-wobble" mood="think" />
            <p className="font-display font-semibold">Rummaging for {phase.ingredient} substitutes…</p>
          </div>
        )}

        {phase.kind === "error" && (
          <div className="space-y-4 py-4">
            <p className="rounded-2xl bg-tomato-soft p-3 text-sm text-tomato" role="alert">
              {phase.message}
            </p>
            <div className="flex gap-2">
              <button type="button" onClick={() => setPhase({ kind: "pick" })} className="rounded-full border border-line px-4 py-2 text-sm font-semibold">
                Back
              </button>
              <button type="button" onClick={() => load(phase.ingredient)} className="rounded-full bg-ink px-4 py-2 text-sm font-semibold text-cream">
                Try again
              </button>
            </div>
          </div>
        )}

        {phase.kind === "options" && (
          <div>
            <button type="button" onClick={() => setPhase({ kind: "pick" })} className="mb-3 inline-flex items-center gap-1 text-sm font-semibold text-ink-soft hover:text-ink">
              <ArrowLeft className="size-4" /> Pick a different ingredient
            </button>
            <p className="mb-3 text-sm">
              Replacing <strong>{phase.ingredient}</strong>. Nutrition is recalculated when you swap.
            </p>
            {phase.options.length === 0 ? (
              <p className="rounded-2xl bg-cream-deep p-4 text-sm text-ink-soft">No safe substitutes found that fit your diet and exclusions.</p>
            ) : (
              <ul className="grid gap-2">
                {phase.options.map((o) => (
                  <li key={o.name} className="rounded-2xl border border-line bg-white p-4" data-testid="swap-option">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="font-semibold">{ingredientLine(o)}</p>
                        <p className="mt-0.5 text-xs text-ink-soft">{o.reason}</p>
                        <div className="mt-2 flex flex-wrap gap-1.5 text-[11px] font-semibold">
                          {o.calories_change_per_serving != null ? (
                            <>
                              <Delta value={o.calories_change_per_serving} unit=" kcal" />
                              <Delta value={o.protein_change_per_serving ?? 0} unit=" g protein" positiveGood />
                            </>
                          ) : (
                            <span className="rounded-full bg-cream-deep px-2 py-0.5 text-ink-soft">nutrition unverified</span>
                          )}
                          <span className="text-ink-soft">per serving</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={applying !== null}
                        onClick={() => apply(phase.ingredient, o)}
                        className="shrink-0 rounded-full bg-carrot px-4 py-2 text-sm font-semibold text-white transition hover:bg-carrot-dark disabled:opacity-50"
                      >
                        {applying === o.name ? "Swapping…" : "Swap it"}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {applyError && (
              <p className="mt-3 rounded-2xl bg-tomato-soft p-3 text-sm text-tomato" role="alert">
                {applyError}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Delta({ value, unit, positiveGood = false }: { value: number; unit: string; positiveGood?: boolean }) {
  const good = positiveGood ? value >= 0 : value <= 0;
  return (
    <span className={`rounded-full px-2 py-0.5 ${value === 0 ? "bg-cream-deep text-ink-soft" : good ? "bg-leaf-soft text-leaf-dark" : "bg-carrot-soft text-carrot-dark"}`}>
      {value > 0 ? "+" : ""}
      {Math.round(value * 10) / 10}
      {unit}
    </span>
  );
}
