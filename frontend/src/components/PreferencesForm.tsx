"use client";

import { Dumbbell, Leaf, Scale, Sparkles, Timer } from "lucide-react";
import type { FieldError, Preferences } from "@/lib/types";
import { EXAMPLE_SETS, GOALS } from "@/lib/preferences";
import { RangeField, Section, Segmented, Stepper, Toggle } from "./controls";
import TermInput from "./TermInput";

const GOAL_ICONS = {
  high_protein: Dumbbell,
  weight_management: Scale,
  balanced: Leaf,
  use_it_up: Timer,
} as const;

export default function PreferencesForm({
  prefs,
  plannerMode,
  daysCount,
  onModeChange,
  onDaysChange,
  onChange,
  onSubmit,
  submitting,
  fieldErrors,
}: {
  prefs: Preferences;
  plannerMode: "quick" | "weekly";
  daysCount: 5 | 7;
  onModeChange: (mode: "quick" | "weekly") => void;
  onDaysChange: (days: 5 | 7) => void;
  onChange: (p: Preferences) => void;
  onSubmit: () => void;
  submitting: boolean;
  fieldErrors: FieldError[];
}) {
  const set = <K extends keyof Preferences>(k: K, v: Preferences[K]) => onChange({ ...prefs, [k]: v });
  const setT = <K extends keyof Preferences["targets"]>(k: K, v: Preferences["targets"][K]) => onChange({ ...prefs, targets: { ...prefs.targets, [k]: v } });
  const errorFor = (prefix: string) => fieldErrors.filter((e) => e.field.startsWith(prefix)).map((e) => e.message);
  const noIngredients = prefs.ingredients.length === 0;

  return (
    <form
      id="preferences"
      className="relative space-y-4 sm:space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!noIngredients) onSubmit();
      }}
      noValidate
    >
      {/* Mode Switcher Banner */}
      <div className="rounded-2xl border border-line bg-paper p-3.5 sm:p-4 shadow-sm">
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="text-[11px] font-bold uppercase tracking-wider text-carrot-dark">Choose Planning Mode</span>
            <h3 className="font-display text-base sm:text-lg font-bold text-ink">What are we cooking today?</h3>
          </div>
          {plannerMode === "weekly" && (
            <div className="flex items-center gap-1 rounded-full border border-line bg-cream p-1">
              <button
                type="button"
                onClick={() => onDaysChange(5)}
                className={`rounded-full px-2.5 py-0.5 text-xs font-semibold transition ${
                  daysCount === 5 ? "bg-leaf text-white shadow-sm" : "text-ink-soft hover:text-ink"
                }`}
              >
                5 Days (Mon–Fri)
              </button>
              <button
                type="button"
                onClick={() => onDaysChange(7)}
                className={`rounded-full px-2.5 py-0.5 text-xs font-semibold transition ${
                  daysCount === 7 ? "bg-leaf text-white shadow-sm" : "text-ink-soft hover:text-ink"
                }`}
              >
                7 Days (Full Week)
              </button>
            </div>
          )}
        </div>

        <div className="grid gap-2.5 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => onModeChange("quick")}
            className={`flex flex-col items-start gap-1 rounded-xl border p-3 sm:p-3.5 text-left transition ${
              plannerMode === "quick"
                ? "border-leaf bg-leaf-soft/50 ring-2 ring-leaf/40 shadow-sm"
                : "border-line bg-white/70 hover:border-leaf/50"
            }`}
          >
            <div className="flex items-center gap-1.5">
              <span className="text-base">⚡</span>
              <span className="font-display text-sm sm:text-base font-bold text-ink">Quick 3 Meals</span>
            </div>
            <p className="text-xs leading-normal text-ink-soft">
              Pantry Rescue: Generate 3 instant, macro-calculated dinner ideas from whatever is already in your fridge.
            </p>
          </button>

          <button
            type="button"
            onClick={() => onModeChange("weekly")}
            className={`flex flex-col items-start gap-1 rounded-xl border p-3 sm:p-3.5 text-left transition ${
              plannerMode === "weekly"
                ? "border-leaf bg-leaf-soft/50 ring-2 ring-leaf/40 shadow-sm"
                : "border-line bg-white/70 hover:border-leaf/50"
            }`}
          >
            <div className="flex items-center gap-1.5">
              <span className="text-base">📅</span>
              <span className="font-display text-sm sm:text-base font-bold text-ink">Weekly Meal Architect</span>
            </div>
            <p className="text-xs leading-normal text-ink-soft">
              Full Week Plan: Cohesive {daysCount}-day schedule with consolidated grocery list and zero ingredient waste.
            </p>
          </button>
        </div>
      </div>

      <div className="grid gap-3.5 sm:gap-4 lg:grid-cols-12">
        <Section title="What's in your kitchen?" kicker="Step 1" className="lg:col-span-7">
          <TermInput
            id="ingredients"
            label="Available ingredients"
            values={prefs.ingredients}
            onChange={(v) => set("ingredients", v)}
            placeholder="paneer, spinach, rice…"
            hint="Separate with commas or press Enter. Tap a chip to edit it."
          />
          {errorFor("ingredients").map((m) => (
            <p key={m} className="mt-1.5 text-xs font-medium text-tomato" role="alert">
              Ingredients: {m}
            </p>
          ))}
          <div className="mt-3">
            <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Or try an example</p>
            <div className="flex flex-wrap gap-1.5">
              {EXAMPLE_SETS.map((ex) => (
                <button
                  key={ex.label}
                  type="button"
                  onClick={() => set("ingredients", ex.ingredients)}
                  className="rounded-full border border-dashed border-carrot/60 bg-carrot-soft/50 px-2.5 py-1 text-xs font-medium text-carrot-dark transition hover:bg-carrot-soft"
                >
                  <span aria-hidden>{ex.emoji}</span> {ex.label}
                </button>
              ))}
            </div>
          </div>
          <div className="mt-3.5 border-t border-line/70 pt-3">
            <Toggle id="pantry" checked={prefs.include_pantry_staples} onChange={(v) => set("include_pantry_staples", v)} label="I have pantry staples (oil, salt, basic spices)" />
          </div>
        </Section>

        <Section title="What's the goal?" kicker="Step 2" className="lg:col-span-5">
          <div role="radiogroup" aria-label="Health goal" className="grid grid-cols-2 gap-2.5">
            {GOALS.map((g) => {
              const Icon = GOAL_ICONS[g.value];
              const active = prefs.goal === g.value;
              return (
                <button
                  key={g.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  data-testid={`goal-${g.value}`}
                  onClick={() => set("goal", g.value)}
                  className={`flex flex-col items-start gap-1.5 rounded-xl border p-3 text-left transition ${
                    active ? "border-leaf bg-leaf-soft shadow-sm ring-2 ring-leaf/30" : "border-line bg-white hover:border-leaf/50"
                  }`}
                >
                  <Icon className={`size-4 ${active ? "text-leaf-dark" : "text-ink-soft"}`} />
                  <span className="text-xs sm:text-sm font-semibold leading-tight">{g.label}</span>
                  <span className="text-[11px] leading-tight text-ink-soft">{g.hint}</span>
                </button>
              );
            })}
          </div>
        </Section>

        <Section title="Nutrition targets" kicker="Per serving" className="lg:col-span-7">
          <div className="space-y-4">
            <RangeField id="calories" label="Calories" value={prefs.targets.calories} min={250} max={1000} step={10} unit="kcal" onChange={(v) => setT("calories", v)} />
            <RangeField id="protein" label="Protein" value={prefs.targets.protein_g} min={10} max={70} step={1} unit="g" onChange={(v) => setT("protein_g", v)} />
            <div className="grid gap-3.5 sm:grid-cols-2">
              <RangeField
                id="carbs"
                label="Carbs"
                value={prefs.targets.carbs_g ?? 60}
                min={0}
                max={200}
                step={5}
                unit="g"
                disabled={prefs.targets.carbs_g == null}
                onChange={(v) => setT("carbs_g", v)}
                trailing={<OptionalSwitch on={prefs.targets.carbs_g != null} label="carbs target" onToggle={(on) => setT("carbs_g", on ? 60 : null)} />}
              />
              <RangeField
                id="fat"
                label="Fat"
                value={prefs.targets.fat_g ?? 20}
                min={0}
                max={100}
                step={1}
                unit="g"
                disabled={prefs.targets.fat_g == null}
                onChange={(v) => setT("fat_g", v)}
                trailing={<OptionalSwitch on={prefs.targets.fat_g != null} label="fat target" onToggle={(on) => setT("fat_g", on ? 20 : null)} />}
              />
            </div>
            <Segmented
              name="priority"
              label="Prioritise"
              value={prefs.targets.priority}
              onChange={(v) => setT("priority", v)}
              options={[
                { value: "calories", label: "Calories" },
                { value: "protein", label: "Protein" },
                { value: "balance", label: "Overall balance" },
              ]}
            />
            {errorFor("targets").map((m) => (
              <p key={m} className="text-xs font-medium text-tomato" role="alert">
                {m}
              </p>
            ))}
          </div>
        </Section>

        <Section title="How you cook" kicker="Step 3" className="lg:col-span-5">
          <div className="space-y-3.5">
            <Segmented
              name="time"
              label="Cooking time"
              value={prefs.max_cook_minutes}
              onChange={(v) => set("max_cook_minutes", v)}
              options={[
                { value: 10, label: "10 min" },
                { value: 20, label: "20 min" },
                { value: 40, label: "40 min" },
              ]}
            />
            <Segmented
              name="cuisine"
              label="Cuisine"
              value={prefs.cuisine}
              onChange={(v) => set("cuisine", v)}
              options={[
                { value: "indian", label: "Indian" },
                { value: "asian", label: "Asian" },
                { value: "mediterranean", label: "Mediterranean" },
                { value: "surprise", label: "Surprise me ✨" },
              ]}
            />
            <Segmented
              name="diet"
              label="Diet"
              value={prefs.diet}
              onChange={(v) => set("diet", v)}
              options={[
                { value: "no_preference", label: "No preference" },
                { value: "vegetarian", label: "Vegetarian" },
                { value: "vegan", label: "Vegan" },
              ]}
            />
            <Stepper id="servings" label="Servings" value={prefs.servings} min={1} max={8} onChange={(v) => set("servings", v)} />
          </div>
        </Section>

        <Section title="Allergies & no-thank-yous" kicker="Strictly excluded" className="lg:col-span-12">
          <div className="grid gap-3.5 md:grid-cols-2">
            <TermInput id="allergies" label="Allergies" tone="tomato" values={prefs.allergies} onChange={(v) => set("allergies", v)} placeholder="peanuts, dairy, gluten…" hint="Matched against ingredient families (e.g. dairy → paneer, ghee)." />
            <TermInput id="avoid" label="Excluded or disliked foods" tone="tomato" values={prefs.avoid} onChange={(v) => set("avoid", v)} placeholder="mushrooms, eggplant…" />
          </div>
          <p className="mt-2.5 text-[11px] text-ink-soft">
            BiteWise rejects recipes containing these, but can&apos;t guarantee allergen safety. Always check labels. Meal-planning help only, not medical advice.
          </p>
        </Section>
      </div>

      <div className="sticky bottom-0 z-20 -mx-4 mt-4 border-t border-line/80 bg-cream/95 px-4 py-3 backdrop-blur sm:static sm:mx-0 sm:border-0 sm:bg-transparent sm:p-0 sm:backdrop-blur-none">
        <div className="flex flex-col items-center gap-2 sm:flex-row sm:justify-end">
          {noIngredients && <span className="text-xs text-ink-soft">Add at least one ingredient to start.</span>}
          <button
            type="submit"
            aria-label="Cook up my menu"
            disabled={submitting || noIngredients}
            className="group inline-flex w-full items-center justify-center gap-2 rounded-full bg-leaf px-6 py-2.5 sm:py-3 font-display text-sm sm:text-base font-semibold text-white shadow-md transition hover:-translate-y-0.5 hover:bg-leaf-dark disabled:translate-y-0 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
          >
            <Sparkles className="size-4 transition group-hover:rotate-12" />
            {plannerMode === "weekly" ? `Cook up my ${daysCount}-day weekly plan` : "Cook up 3 recipes"}
          </button>
        </div>
      </div>
    </form>
  );
}

function OptionalSwitch({ on, onToggle, label }: { on: boolean; onToggle: (on: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      onClick={() => onToggle(!on)}
      aria-pressed={on}
      aria-label={`${on ? "Remove" : "Set"} ${label}`}
      className={`rounded-full px-2.5 py-1 text-xs font-semibold transition ${on ? "bg-leaf-soft text-leaf-dark" : "bg-white text-ink-soft ring-1 ring-line hover:ring-leaf"}`}
    >
      {on ? "On" : "Optional"}
    </button>
  );
}
