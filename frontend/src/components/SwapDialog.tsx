"use client";

import { ArrowLeft, ArrowRight, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useAccount } from "@/lib/account";
import { api, ApiError } from "@/lib/api";
import { ingredientLine } from "@/lib/format";
import type { Preferences, Recipe, SubstituteOption } from "@/lib/types";
import { useModal } from "./controls";

type Phase = { kind: "pick" } | { kind: "loading"; ingredient: string } | { kind: "options"; ingredient: string; options: SubstituteOption[] } | { kind: "error"; ingredient: string; message: string };

export default function SwapDialog({
  recipe,
  prefs,
  onClose,
  onSwapped,
  ingredient,
}: {
  recipe: Recipe;
  prefs: Preferences;
  onClose: () => void;
  onSwapped: (updated: Recipe, from: string, to: string) => void;
  /** Start with this ingredient picked (its substitutes load straight away). */
  ingredient?: string;
}) {
  const preselected = ingredient && recipe.ingredients.some((i) => i.name === ingredient) ? ingredient : null;
  const [phase, setPhase] = useState<Phase>(preselected ? { kind: "loading", ingredient: preselected } : { kind: "pick" });
  const [applying, setApplying] = useState<string | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useModal(dialogRef, onClose);
  const { can, handleGateError, refresh } = useAccount();
  const macros = can("macros");

  const load = (ingredient: string) => {
    setApplyError(null);
    setPhase({ kind: "loading", ingredient });
    void fetchOptions(ingredient);
  };

  const fetchOptions = async (ingredient: string) => {
    try {
      const res = await api.substitutions(recipe, ingredient, prefs);
      setPhase({ kind: "options", ingredient, options: res.options });
      void refresh();
    } catch (e) {
      // Sign-in and quota answers get their own dialog; this one steps aside.
      if (handleGateError(e)) return onClose();
      setPhase({ kind: "error", ingredient, message: e instanceof ApiError ? e.message : "Couldn't fetch substitutes." });
    }
  };

  // A preselected ingredient opens in the loading phase; fetch its substitutes once, on mount.
  const first = useRef(preselected);
  useEffect(() => {
    if (first.current) void fetchOptions(first.current);
    first.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once for the ingredient the dialog opened with
  }, []);

  const apply = async (ingredient: string, o: SubstituteOption) => {
    setApplying(o.name);
    setApplyError(null);
    try {
      const updated = await api.swap(recipe, ingredient, { name: o.name, quantity: o.quantity, unit: o.unit }, prefs);
      onSwapped(updated, ingredient, o.name);
    } catch (e) {
      if (handleGateError(e)) return onClose();
      setApplyError(e instanceof ApiError ? e.message : "Swap failed.");
    } finally {
      setApplying(null);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-ink/35 motion-safe:animate-fade sm:items-center sm:p-6" onClick={onClose}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="swap-title"
        onClick={(e) => e.stopPropagation()}
        className="max-h-[88vh] w-full max-w-lg overflow-y-auto rounded-t-lg border border-line bg-surface p-6 outline-none sm:rounded-lg"
      >
        <div className="mb-4 flex items-start justify-between gap-4">
          <div>
            <p className="text-[13px] font-medium text-stone">Swap an ingredient</p>
            <h2 id="swap-title" className="display text-[1.9rem]">
              {recipe.name}
            </h2>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="grid size-9 shrink-0 place-items-center rounded-md text-stone hover:bg-line/60 hover:text-ink">
            <X className="size-5" />
          </button>
        </div>

        {phase.kind === "pick" && (
          <>
            <p className="mb-3 text-sm text-stone">Which ingredient should be replaced?</p>
            <ul className="grid gap-2">
              {recipe.ingredients.map((i) => (
                <li key={i.name}>
                  <button
                    type="button"
                    data-testid="swap-pick"
                    onClick={() => load(i.name)}
                    className="flex w-full items-center justify-between rounded-md border border-line bg-surface px-4 py-2.5 text-left text-sm font-medium transition-colors hover:border-terracotta hover:bg-terracotta-wash/50"
                  >
                    {ingredientLine(i)}
                    <ArrowRight className="size-4 text-stone" />
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}

        {phase.kind === "loading" && (
          <div className="flex flex-col items-center gap-3 py-10" role="status">
            <div className="skeleton h-3 w-40 rounded-sm" />
            <p className="display text-[1.3rem]">Finding substitutes for {phase.ingredient}…</p>
          </div>
        )}

        {phase.kind === "error" && (
          <div className="space-y-4 py-4">
            <p className="rounded-md bg-brick-wash p-3 text-sm text-brick" role="alert">
              {phase.message}
            </p>
            <div className="flex gap-2">
              <button type="button" onClick={() => setPhase({ kind: "pick" })} className="rounded-md border border-line-strong px-4 py-2 text-sm font-semibold">
                Back
              </button>
              <button type="button" onClick={() => load(phase.ingredient)} className="rounded-md bg-ink px-4 py-2 text-sm font-semibold text-canvas">
                Try again
              </button>
            </div>
          </div>
        )}

        {phase.kind === "options" && (
          <div>
            <button type="button" onClick={() => setPhase({ kind: "pick" })} className="mb-3 inline-flex items-center gap-1 text-sm font-semibold text-stone hover:text-ink">
              <ArrowLeft className="size-4" /> Pick a different ingredient
            </button>
            <p className="mb-3 text-sm">
              Replacing <strong>{phase.ingredient}</strong>. Nutrition is recalculated when you swap.
            </p>
            {phase.options.length === 0 ? (
              <p className="rounded-md bg-canvas p-4 text-sm text-stone">No safe substitutes fit your diet and exclusions.</p>
            ) : (
              <ul className="grid gap-2">
                {phase.options.map((o) => (
                  <li key={o.name} className="rounded-md border border-line bg-surface p-4" data-testid="swap-option">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="font-semibold">{ingredientLine(o)}</p>
                        <p className="mt-0.5 text-xs text-stone">{o.reason}</p>
                        <div className="mt-2 flex flex-wrap gap-1.5 text-[11px] font-semibold">
                          {!macros ? (
                            <span className="rounded-sm bg-canvas px-2 py-0.5 text-stone">sign in to see the nutrition change</span>
                          ) : o.calories_change_per_serving != null ? (
                            <>
                              <Delta value={o.calories_change_per_serving} unit=" kcal" />
                              <Delta value={o.protein_change_per_serving ?? 0} unit=" g protein" positiveGood />
                            </>
                          ) : (
                            <span className="rounded-sm bg-canvas px-2 py-0.5 text-stone">nutrition unverified</span>
                          )}
                          {macros && <span className="text-stone">per serving</span>}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={applying !== null}
                        onClick={() => apply(phase.ingredient, o)}
                        className="shrink-0 rounded-md bg-terracotta-deep px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#9a3f1f] disabled:opacity-50"
                      >
                        {applying === o.name ? "Swapping…" : "Swap it"}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {applyError && (
              <p className="mt-3 rounded-md bg-brick-wash p-3 text-sm text-brick" role="alert">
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
    <span className={`num rounded-sm px-2 py-0.5 ${value === 0 ? "bg-canvas text-stone" : good ? "bg-sage-wash text-sage" : "bg-ochre-wash text-ochre-ink"}`}>
      {value > 0 ? "+" : ""}
      {Math.round(value * 10) / 10}
      {unit}
    </span>
  );
}
