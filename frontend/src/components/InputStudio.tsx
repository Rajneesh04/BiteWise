"use client";

import { Check, ChevronDown, ChevronLeft, Lock } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useAccount } from "@/lib/account";
import { usageHint } from "@/lib/quota";
import {
  DAILY_LIMITS,
  GOAL_PRESETS,
  MIN_SLOTS,
  SLOTS,
  SLOT_LABEL,
  energySplit,
  fmtInt,
  macroBalance,
  normalizeSlots,
  sharePercents,
  singleDishTargets,
  slotShares,
  slotTargets,
  type GoalPreset,
} from "@/lib/mealPlan";
import {
  CUISINES,
  HIGH_SPEED_MINUTES,
  MAX_INGREDIENTS,
  QUICK_DIETS,
  RELAXED_MINUTES,
  STAPLE_GROUPS,
  exclusionsOf,
  generalPantry,
  isDefaultPantry,
  quickDiet,
  withDiet,
  withExclusions,
} from "@/lib/preferences";
import { REQUEST_MAX_CHARS, type StudioState } from "@/lib/studio";
import type { DailyTargets, FieldError, MealSlot, Preferences } from "@/lib/types";
import { LockChip } from "./Account";
import { NumberField, Pill, Segmented, Step, Stepper, btnQuiet } from "./controls";
import TermInput from "./TermInput";

export const MACRO_COLORS = { kcal: "#1c1b18", protein: "#4a6b53", carbs: "#d49a35", fat: "#3b5266" };

/** Steps under "More options", one open at a time. */
const ADVANCED = ["macros", "diet", "request", "exclusions"] as const;
type AdvancedId = (typeof ADVANCED)[number];
type Section = "cadence" | "slot" | "pantry" | AdvancedId;

const STEP_TITLE: Record<AdvancedId, string> = {
  macros: "Daily macros",
  diet: "Diet & style",
  request: "Special requests",
  exclusions: "Exclusions",
};

/** The goal presets as quick-setup buttons, lightest first. "Custom" is the exact macros under More options. */
const QUICK_GOALS: { value: GoalPreset; label: string }[] = [
  { value: "weight_management", label: "Lose fat" },
  { value: "balanced", label: "Stay fit" },
  { value: "high_protein", label: "Build muscle" },
];

export default function InputStudio({
  prefs,
  onPrefs,
  studio,
  onStudio,
  onSubmit,
  submitting,
  fieldErrors,
  onBack,
  backLabel = "Back",
}: {
  prefs: Preferences;
  onPrefs: (p: Preferences) => void;
  studio: StudioState;
  onStudio: (s: StudioState) => void;
  onSubmit: () => void;
  submitting: boolean;
  fieldErrors: FieldError[];
  /** Phones: a back button beside the title, returning to the landing or the week. */
  onBack?: () => void;
  backLabel?: string;
}) {
  const set = <K extends keyof Preferences>(k: K, v: Preferences[K]) => onPrefs({ ...prefs, [k]: v });
  const { me, can, gate, openSignIn, maxSlots } = useAccount();
  const customAllowed = can("custom_targets");
  const cuisinesAllowed = can("cuisines");
  const requestsAllowed = can("special_requests");
  const errorsFor = (...prefixes: string[]) => fieldErrors.filter((e) => prefixes.some((p) => e.field.startsWith(p)));
  const week = studio.mode === "week";
  const noIngredients = prefs.ingredients.length === 0;
  const tooFewSlots = week && studio.mealSlots.length < MIN_SLOTS;
  const formRef = useRef<HTMLFormElement>(null);

  const [pantryOpen, setPantryOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [open, setOpen] = useState<AdvancedId | null>(ADVANCED[0]);
  const [seen, setSeen] = useState<Set<string>>(() => new Set([ADVANCED[0]]));
  const show = (id: AdvancedId | null) => {
    setOpen(id);
    if (id) setSeen((v) => new Set(v).add(id));
  };
  const step = (id: AdvancedId) => {
    const i = ADVANCED.indexOf(id);
    const next = ADVANCED[i + 1];
    return {
      id,
      number: i + 1,
      title: STEP_TITLE[id],
      open: open === id,
      done: seen.has(id),
      onToggle: () => show(open === id ? null : id),
      onNext: next ? () => show(next) : undefined,
      nextLabel: next ? STEP_TITLE[next] : undefined,
    };
  };
  const reveal = (s: Section | null) => {
    if (s === "pantry") setPantryOpen(true);
    else if (s && (ADVANCED as readonly string[]).includes(s)) {
      setMoreOpen(true);
      show(s as AdvancedId);
    }
  };
  // Open the section holding the first field error (adjusting state during render, not in an effect).
  const [errorsShown, setErrorsShown] = useState(fieldErrors);
  if (errorsShown !== fieldErrors) {
    setErrorsShown(fieldErrors);
    if (fieldErrors.length) reveal(stepForField(fieldErrors[0].field, week));
  }
  // ...and bring its message into view.
  useEffect(() => {
    if (!fieldErrors.length) return;
    const id = requestAnimationFrame(() => {
      const msg = Array.from(formRef.current?.querySelectorAll<HTMLElement>('[role="alert"]') ?? []).find((n) => n.offsetParent !== null);
      msg?.scrollIntoView({ block: "center", behavior: "smooth" });
    });
    return () => cancelAnimationFrame(id);
  }, [fieldErrors]);

  const exclusions = exclusionsOf(prefs);
  const presetGoal = GOAL_PRESETS.find((g) => g.value === prefs.goal && g.daily);
  const cuisineLabel =
    cuisinesAllowed && prefs.cuisines.length ? prefs.cuisines.map((c) => CUISINES.find((x) => x.value === c)?.label ?? c).join(", ") : "Any cuisine";
  const hint = usageHint(me, week ? "week" : "dish");
  const exclusionCount = prefs.allergies.length + prefs.avoid.length;
  const veg = prefs.diet === "vegetarian" || prefs.diet === "high_protein_veg";
  const n = prefs.ingredients.length;
  const pantrySummary = noIngredients
    ? "Empty"
    : isDefaultPantry(prefs.ingredients, prefs.diet, exclusions)
      ? `Everyday Indian kitchen · ${n} items`
      : `${n} ${n === 1 ? "item" : "items"}: ${prefs.ingredients.slice(0, 3).join(", ")}${n > 3 ? "…" : ""}`;
  const moreSet = [
    !presetGoal && "Custom macros",
    prefs.diet === "high_protein_veg" && "High-protein veg",
    cuisinesAllowed && prefs.cuisines.length > 0 && cuisineLabel,
    exclusionCount > 0 && `${exclusionCount} ${exclusionCount === 1 ? "exclusion" : "exclusions"}`,
    requestsAllowed && studio.request.trim() && "Request added",
  ].filter(Boolean);

  return (
    <form
      id="studio"
      ref={formRef}
      aria-labelledby="studio-title"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!noIngredients && !tooFewSlots) onSubmit();
      }}
      className="flex min-h-full flex-col"
    >
      <div className="flex-1 space-y-4 px-4 pb-5 pt-3 sm:space-y-5 sm:px-6 sm:pt-4">
        <div className="flex items-center gap-1">
          {onBack && (
            <button type="button" onClick={onBack} aria-label={backLabel} title={backLabel} className="-ml-2 grid size-11 shrink-0 place-items-center rounded-md text-ink hover:bg-surface lg:hidden" data-testid="setup-back">
              <ChevronLeft aria-hidden className="size-5" />
            </button>
          )}
          <h2 id="studio-title" className="display text-[1.5rem] text-ink sm:text-[1.65rem]">
            {week ? "Set up your week" : "Set up one meal"}
          </h2>
        </div>

        <Choice
          label="Planning mode"
          name="mode"
          value={studio.mode}
          onChange={(mode) => onStudio({ ...studio, mode })}
          className="grid-cols-2 rounded-xl border border-line-strong bg-surface p-1"
          compact
          options={[
            { value: "week", label: "Week plan" },
            { value: "single", label: "One meal" },
          ]}
        />

        <Field id="essential-diet" label="What do you eat?">
          <Choice
            labelledBy="essential-diet-label"
            name="diet"
            value={quickDiet(prefs.diet)}
            onChange={(d) => {
              if (d !== quickDiet(prefs.diet)) onPrefs(withDiet(prefs, d));
            }}
            className="grid-cols-4"
            options={QUICK_DIETS}
          />
        </Field>

        <Field id="goal" testId="step-goal" label="Your goal">
          <Choice
            labelledBy="goal-label"
            name="goal"
            value={(presetGoal?.value ?? "custom") as GoalPreset}
            onChange={(g) => {
              const preset = GOAL_PRESETS.find((x) => x.value === g);
              onPrefs({ ...prefs, goal: g });
              if (preset?.daily) onStudio({ ...studio, daily: preset.daily, priority: presetPriority(g) });
            }}
            className="grid-cols-3"
            tall
            options={QUICK_GOALS.map((g) => ({
              value: g.value,
              label: g.label,
              sub: `${fmtInt(GOAL_PRESETS.find((x) => x.value === g.value)!.daily!.calories)} kcal`,
            }))}
          />
          {!presetGoal && (
            <p className="mt-2 text-[12px] text-stone">
              <span data-testid="step-goal-summary">Custom targets</span> · <span className="num text-ink">{fmtInt(studio.daily.calories)} kcal</span>,{" "}
              <span className="num text-sage">{studio.daily.protein_g} g protein</span>
            </p>
          )}
        </Field>

        {week ? (
          <Field id="cadence" testId="step-cadence" label="Meals each day">
            <MealToggles studio={studio} onStudio={onStudio} maxSlots={maxSlots} onLocked={() => openSignIn("max_slots")} />
            {errorsFor("meal_slots").map((e) => (
              <FieldMsg key={e.message}>{e.message}</FieldMsg>
            ))}
          </Field>
        ) : (
          <Field id="slot" testId="step-slot" label="Which meal?">
            <SingleSlot studio={studio} onStudio={onStudio} />
            {errorsFor("meal_slots").map((e) => (
              <FieldMsg key={e.message}>{e.message}</FieldMsg>
            ))}
          </Field>
        )}

        <div className="rounded-[14px] border border-line bg-surface">
          <section data-testid="step-pantry" data-open={pantryOpen ? "true" : "false"}>
            <h3 className="m-0">
              <button
                type="button"
                id="pantry-head"
                aria-expanded={pantryOpen}
                aria-controls="pantry-panel"
                data-testid="step-pantry-toggle"
                onClick={() => setPantryOpen((o) => !o)}
                className="flex min-h-14 w-full items-center gap-3 rounded-t-[14px] px-3.5 py-2.5 text-left"
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-[14px] font-semibold text-ink">Pantry</span>
                  <span data-testid="step-pantry-summary" className={`block truncate text-[12px] ${noIngredients ? "font-medium text-brick" : "text-stone"}`}>
                    {pantrySummary}
                  </span>
                </span>
                <span className="shrink-0 text-[13px] font-semibold text-terracotta-deep">{pantryOpen ? "Done" : "Edit"}</span>
              </button>
            </h3>
            <div id="pantry-panel" role="region" aria-labelledby="pantry-head" hidden={!pantryOpen} className="border-t border-line px-3.5 pb-4 pt-3">
              <TermInput
                id="ingredients"
                label="Ingredients you have"
                values={prefs.ingredients}
                onChange={(v) => set("ingredients", v)}
                placeholder="paneer, spinach, rice…"
                max={MAX_INGREDIENTS}
              />
              {errorsFor("ingredients").map((e) => (
                <FieldMsg key={e.message}>Ingredients: {e.message}</FieldMsg>
              ))}
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className={`${btnQuiet} min-h-11`}
                  data-testid="add-general-pantry"
                  disabled={n >= MAX_INGREDIENTS}
                  onClick={() => set("ingredients", generalPantry(prefs.ingredients, prefs.diet, exclusions))}
                >
                  <Check className="size-4" /> Everyday Indian pantry
                </button>
                {n > 0 && (
                  <button type="button" className={`${btnQuiet} min-h-11`} data-testid="clear-ingredients" onClick={() => set("ingredients", [])}>
                    Clear all
                  </button>
                )}
                <span className="num ml-auto text-[11px] text-stone">
                  {n} / {MAX_INGREDIENTS}
                </span>
              </div>
              <QuickStaples values={prefs.ingredients} onChange={(v) => set("ingredients", v)} />
              <div className="mt-4">
                <Segmented
                  label="Ingredient rule"
                  name="pantry"
                  value={prefs.include_pantry_staples ? "staples" : "strict"}
                  onChange={(v) => set("include_pantry_staples", v === "staples")}
                  options={[
                    { value: "staples", label: "Allow pantry staples", hint: "Oil, salt, dry spices" },
                    { value: "strict", label: "Only these ingredients", hint: "Nothing added" },
                  ]}
                />
              </div>
            </div>
          </section>

          <section data-testid="more-options" data-open={moreOpen ? "true" : "false"} className="border-t border-line">
            <h3 className="m-0">
              <button
                type="button"
                id="more-head"
                aria-expanded={moreOpen}
                aria-controls="more-panel"
                data-testid="more-options-toggle"
                onClick={() => setMoreOpen((o) => !o)}
                className="flex min-h-14 w-full items-center gap-3 px-3.5 py-2.5 text-left"
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-[14px] font-semibold text-ink">More options</span>
                  <span className="block truncate text-[12px] text-stone" data-testid="more-options-summary">
                    {moreSet.length ? moreSet.join(" · ") : "Exact macros, cuisines, cook time, allergies, requests"}
                  </span>
                </span>
                <ChevronDown aria-hidden className={`size-4 shrink-0 text-stone transition-transform ${moreOpen ? "rotate-180" : ""}`} />
              </button>
            </h3>
            <div id="more-panel" role="region" aria-labelledby="more-head" hidden={!moreOpen} className="border-t border-line px-3.5">
              <Step
                {...step("macros")}
                summary={`${fmtInt(studio.daily.calories)} kcal · P ${studio.daily.protein_g} g · C ${studio.daily.carbs_g} g · F ${studio.daily.fat_g} g`}
                aside={<span className="text-[12px] text-stone">Per person</span>}
              >
                {customAllowed ? (
                  <Macros
                    daily={studio.daily}
                    onChange={(daily) => {
                      onStudio({ ...studio, daily });
                      if (prefs.goal !== "custom") onPrefs({ ...prefs, goal: "custom" });
                    }}
                  />
                ) : (
                  <div data-testid="macros-readonly">
                    <dl className="num grid grid-cols-4 gap-2 text-[13px]">
                      {(
                        [
                          ["Calories", `${fmtInt(studio.daily.calories)}`, "kcal"],
                          ["Protein", `${studio.daily.protein_g}`, "g"],
                          ["Carbs", `${studio.daily.carbs_g}`, "g"],
                          ["Fat", `${studio.daily.fat_g}`, "g"],
                        ] as const
                      ).map(([label, v, unit]) => (
                        <div key={label} className="rounded-md border border-line bg-surface px-2 py-1.5">
                          <dt className="font-sans text-[11px] text-stone">{label}</dt>
                          <dd className="font-semibold text-ink">
                            {v}
                            <span className="text-[11px] font-normal text-stone"> {unit}</span>
                          </dd>
                        </div>
                      ))}
                    </dl>
                    <div className="mt-3">
                      <LockChip reason="custom_targets" label="Sign in to set your own numbers" testId="lock-custom-targets" />
                    </div>
                  </div>
                )}
                {errorsFor("daily_targets", "targets").map((e) => (
                  <FieldMsg key={e.field}>{e.message}</FieldMsg>
                ))}
                {customAllowed && (
                  <div className="mt-4">
                    <p className="mb-1.5 text-[13px] font-semibold">If a dish can&apos;t hit every number, favour</p>
                    <Segmented
                      label="Priority"
                      name="priority"
                      value={studio.priority}
                      onChange={(priority) => onStudio({ ...studio, priority })}
                      options={[
                        { value: "calories", label: "Calories" },
                        { value: "protein", label: "Protein" },
                        { value: "balance", label: "Balance" },
                      ]}
                    />
                  </div>
                )}
                {week && <CadenceSplit studio={studio} />}
              </Step>

              <Step {...step("diet")} summary={`${prefs.diet === "high_protein_veg" ? "High-protein veg · " : ""}${cuisineLabel} · ${prefs.max_cook_minutes} min · ${prefs.servings} ${prefs.servings === 1 ? "person" : "people"}`}>
                {veg && (
                  <div className="mb-4">
                    <Pill
                      pressed={prefs.diet === "high_protein_veg"}
                      testId="diet-high_protein_veg"
                      onClick={() => onPrefs(withDiet(prefs, prefs.diet === "high_protein_veg" ? "vegetarian" : "high_protein_veg"))}
                    >
                      High-protein veg
                    </Pill>
                  </div>
                )}
                <p className="mb-2 text-[13px] font-semibold">Cuisine styles</p>
                <div className="flex flex-wrap gap-1.5">
                  {CUISINES.map((c) => {
                    const on = prefs.cuisines.includes(c.value);
                    return (
                      <Pill
                        key={c.value}
                        pressed={on}
                        testId={`cuisine-${c.value}`}
                        locked={!cuisinesAllowed}
                        onLocked={() => gate("cuisines")}
                        onClick={() => onPrefs({ ...prefs, cuisine: "surprise", cuisines: on ? prefs.cuisines.filter((x) => x !== c.value) : [...prefs.cuisines, c.value] })}
                      >
                        {c.label}
                      </Pill>
                    );
                  })}
                </div>
                <p className="mb-2 mt-4 text-[13px] font-semibold">Cook time</p>
                <Pill
                  pressed={prefs.max_cook_minutes <= HIGH_SPEED_MINUTES}
                  testId="cuisine-high-speed"
                  onClick={() => set("max_cook_minutes", prefs.max_cook_minutes <= HIGH_SPEED_MINUTES ? RELAXED_MINUTES : HIGH_SPEED_MINUTES)}
                >
                  Quick, under {HIGH_SPEED_MINUTES} min
                </Pill>
                <div className="mt-4">
                  <Stepper id="servings" label="Cooking for" value={prefs.servings} min={1} max={8} onChange={(v) => set("servings", v)} suffix={prefs.servings === 1 ? "person" : "people"} />
                </div>
                {errorsFor("diet", "cuisine", "max_cook_minutes", "servings").map((e) => (
                  <FieldMsg key={e.field}>{e.message}</FieldMsg>
                ))}
              </Step>

              <Step
                {...step("request")}
                summary={!requestsAllowed ? "Sign in to add requests" : studio.request.trim() ? `“${studio.request.trim()}”` : "None"}
                aside={<span className="text-[12px] text-stone">Optional</span>}
              >
                {!requestsAllowed ? (
                  <div data-testid="request-locked">
                    <LockChip reason="special_requests" label="Sign in to add special requests" testId="lock-special-requests" />
                  </div>
                ) : (
                  <>
                    <label htmlFor="request" className="sr-only">
                      Anything specific for this {week ? "week" : "meal"}
                    </label>
                    <textarea
                      id="request"
                      data-testid="request-input"
                      value={studio.request}
                      maxLength={REQUEST_MAX_CHARS}
                      rows={3}
                      onChange={(e) => onStudio({ ...studio, request: e.target.value.slice(0, REQUEST_MAX_CHARS) })}
                      placeholder={week ? "e.g. Rajma chawal on Sunday, more South Indian breakfasts, no deep-fried snacks" : "e.g. something with paneer, or Masala Dosa"}
                      className="w-full resize-y rounded-md border border-line-strong bg-surface px-3 py-2 text-[14px] leading-relaxed text-ink placeholder:text-stone/80 focus:border-ink focus:outline-none"
                    />
                    <p className="num mt-1 text-right text-[11px] text-stone">
                      {studio.request.length}/{REQUEST_MAX_CHARS}
                    </p>
                  </>
                )}
                {errorsFor("request").map((e) => (
                  <FieldMsg key={e.message}>{e.message}</FieldMsg>
                ))}
              </Step>

              <Step
                {...step("exclusions")}
                summary={
                  exclusionCount === 0
                    ? "None"
                    : [prefs.allergies.length && `Allergies: ${prefs.allergies.join(", ")}`, prefs.avoid.length && `Leaving out: ${prefs.avoid.join(", ")}`].filter(Boolean).join(" · ")
                }
              >
                <div className="space-y-4">
                  <TermInput
                    id="allergies"
                    label="Allergies"
                    tone="exclude"
                    values={prefs.allergies}
                    onChange={(v) => onPrefs(withExclusions(prefs, { allergies: v }))}
                    placeholder="peanuts, dairy, gluten…"
                    hint="Matched against ingredient families: dairy also excludes paneer and ghee."
                  />
                  <TermInput id="avoid" label="Foods to leave out" tone="exclude" values={prefs.avoid} onChange={(v) => onPrefs(withExclusions(prefs, { avoid: v }))} placeholder="mushrooms, eggplant…" />
                </div>
                {errorsFor("allergies", "avoid").map((e) => (
                  <FieldMsg key={e.field}>{e.message}</FieldMsg>
                ))}
                <p className="mt-3 text-[12px] leading-relaxed text-stone">
                  Dishes containing these are rejected, but allergen safety can&apos;t be guaranteed. Check labels. MenuGoblin is meal-planning help, not medical advice.
                </p>
              </Step>
            </div>
          </section>
        </div>
      </div>

      {/* In the page flow on phones so it never sits over a control; pinned to the rail's bottom on desktop. */}
      <div className="border-t border-line bg-canvas px-4 pb-4 pt-3 sm:px-6 lg:sticky lg:bottom-0 lg:z-10" data-testid="studio-cta">
        {(noIngredients || tooFewSlots) && (
          <p className="mb-2 text-[13px] font-medium text-brick">{noIngredients ? "Your pantry is empty." : `Pick at least ${MIN_SLOTS} meals a day.`}</p>
        )}
        <button
          type="submit"
          disabled={submitting || noIngredients || tooFewSlots}
          data-testid="generate"
          className="flex h-14 w-full items-center justify-center rounded-[14px] bg-terracotta-deep px-4 text-[17px] font-bold text-white transition-colors hover:bg-[#9a3f1f] disabled:cursor-not-allowed disabled:opacity-45"
        >
          {submitting ? "Planning…" : week ? "Plan my week" : `Suggest 3 ${SLOT_LABEL[studio.singleSlot].toLowerCase()} dishes`}
        </button>
        {hint && (
          <p className="mt-2 text-center text-[12px] text-stone" data-testid="usage-hint">
            {hint}
          </p>
        )}
      </div>
    </form>
  );
}

/** The section holding a backend field error. */
function stepForField(field: string, week: boolean): Section | null {
  if (field.startsWith("meal_slots")) return week ? "cadence" : "slot";
  if (field.startsWith("ingredients")) return "pantry";
  if (field.startsWith("daily_targets") || field.startsWith("targets")) return "macros";
  if (field.startsWith("request")) return "request";
  if (field.startsWith("allergies") || field.startsWith("avoid")) return "exclusions";
  if (["diet", "cuisine", "max_cook_minutes", "servings"].some((f) => field.startsWith(f))) return "diet";
  return null;
}

/** An always-visible quick-setup field. `data-open` keeps it addressable like the collapsible steps. */
function Field({ id, testId, label, children }: { id: string; testId?: string; label: string; children: ReactNode }) {
  return (
    <div data-testid={testId ?? id} data-open="true">
      <p id={`${id}-label`} className="mb-2 text-[14px] font-bold text-ink">
        {label}
      </p>
      {children}
    </div>
  );
}

/** Large single-choice buttons (radio semantics). */
function Choice<T extends string>({
  label,
  labelledBy,
  name,
  value,
  options,
  onChange,
  className,
  tall,
  compact,
}: {
  label?: string;
  labelledBy?: string;
  name: string;
  value: T;
  options: { value: T; label: string; sub?: string }[];
  onChange: (v: T) => void;
  className: string;
  tall?: boolean;
  /** Buttons inside a track (the mode switch). */
  compact?: boolean;
}) {
  return (
    <div role="radiogroup" aria-label={label} aria-labelledby={labelledBy} className={`grid ${compact ? "gap-1" : "gap-2"} ${className}`}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            data-testid={`${name}-${o.value}`}
            onClick={() => onChange(o.value)}
            className={`flex flex-col items-center justify-center gap-0.5 px-1.5 text-center transition-colors ${tall ? "min-h-16" : compact ? "min-h-11" : "min-h-12"} ${
              compact ? "rounded-lg" : "rounded-xl border"
            } ${on ? "border-ink bg-ink text-canvas" : `${compact ? "" : "border-line-strong bg-surface hover:border-ink"} text-ink hover:bg-canvas`}`}
          >
            <span className="text-[14px] font-semibold leading-tight">{o.label}</span>
            {o.sub && <span className={`num text-[11px] ${on ? "text-line" : "text-stone"}`}>{o.sub}</span>}
          </button>
        );
      })}
    </div>
  );
}

function FieldMsg({ children }: { children: React.ReactNode }) {
  return (
    <p className="mt-2 text-[12px] font-medium text-brick" role="alert">
      {children}
    </p>
  );
}

/** Meals-per-day toggles: at least {@link MIN_SLOTS}, at most what the tier allows. */
function MealToggles({ studio, onStudio, maxSlots, onLocked }: { studio: StudioState; onStudio: (s: StudioState) => void; maxSlots: number; onLocked: () => void }) {
  const selected = studio.mealSlots;
  const toggle = (slot: MealSlot) => {
    const on = selected.includes(slot);
    if (on && selected.length <= MIN_SLOTS) return;
    onStudio({ ...studio, mealSlots: normalizeSlots(on ? selected.filter((s) => s !== slot) : [...selected, slot]) });
  };
  return (
    <div role="group" aria-labelledby="cadence-label" className="flex flex-wrap gap-2">
      {SLOTS.map((s) => {
        const on = selected.includes(s.value);
        const minLocked = on && selected.length <= MIN_SLOTS;
        const tierLocked = !on && selected.length >= maxSlots;
        return (
          <button
            key={s.value}
            type="button"
            aria-pressed={tierLocked ? false : on}
            data-locked={tierLocked ? "true" : undefined}
            disabled={minLocked}
            title={minLocked ? `Keep at least ${MIN_SLOTS} meals a day` : tierLocked ? "Sign in to use this" : undefined}
            onClick={tierLocked ? onLocked : () => toggle(s.value)}
            data-testid={`slot-${s.value}`}
            className={`inline-flex h-11 items-center gap-1.5 rounded-full border px-3.5 text-[14px] font-semibold transition-colors disabled:cursor-not-allowed ${
              tierLocked
                ? "border-dashed border-line-strong bg-canvas text-stone hover:border-ink"
                : on
                  ? "border-terracotta bg-terracotta-wash text-brick"
                  : "border-line-strong bg-surface text-ink hover:border-ink"
            }`}
          >
            {tierLocked && <Lock aria-hidden className="size-3.5" />}
            {SLOT_LABEL[s.value]}
            {tierLocked && <span className="sr-only">, sign in required</span>}
          </button>
        );
      })}
    </div>
  );
}

/** How the day's targets split across the chosen meals. */
function CadenceSplit({ studio }: { studio: StudioState }) {
  const pct = sharePercents(studio.mealSlots);
  const shares = slotShares(studio.mealSlots);
  return (
    <div className="mt-5" data-testid="cadence-split">
      <p className="mb-2 text-[13px] font-semibold">Per meal</p>
      <div className="flex h-2 overflow-hidden rounded-full bg-line">
        {shares.map((s, i) => (
          <span key={s.slot} style={{ width: `${s.share * 100}%`, background: SLOT_TONES[s.slot] }} className={i > 0 ? "border-l-2 border-canvas" : ""} />
        ))}
      </div>
      <table className="mt-2.5 w-full text-[12px]">
        <caption className="sr-only">How daily targets are split across meals</caption>
        <tbody>
          {shares.map((s) => {
            const t = slotTargets(studio.daily, s.share);
            return (
              <tr key={s.slot} className="border-b border-line/70 last:border-0">
                <th scope="row" className="py-1 text-left font-medium text-ink">
                  <span aria-hidden className="mr-2 inline-block size-2 rounded-full align-middle" style={{ background: SLOT_TONES[s.slot] }} />
                  {SLOT_LABEL[s.slot]}
                </th>
                <td className="num py-1 text-right text-stone">{pct[s.slot]}%</td>
                <td className="num py-1 text-right">{fmtInt(t.calories)} kcal</td>
                <td className="num py-1 text-right text-sage">{Math.round(t.protein_g)} g P</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export const SLOT_TONES: Record<MealSlot, string> = {
  breakfast: "#d49a35",
  lunch: "#4a6b53",
  snack: "#3b5266",
  dinner: "#c85a32",
};

function SingleSlot({ studio, onStudio }: { studio: StudioState; onStudio: (s: StudioState) => void }) {
  const t = singleDishTargets(studio.daily, studio.mealSlots, studio.singleSlot, studio.priority);
  return (
    <div>
      <Choice
        labelledBy="slot-label"
        name="single"
        value={studio.singleSlot}
        onChange={(singleSlot) => onStudio({ ...studio, singleSlot })}
        className="grid-cols-2 min-[380px]:grid-cols-4"
        options={SLOTS.map((s) => ({ value: s.value, label: SLOT_LABEL[s.value] }))}
      />
      <p className="mt-2.5 text-[12px] text-stone">
        Sized to <span className="num text-ink">{fmtInt(t.calories)} kcal</span> and <span className="num text-sage">{Math.round(t.protein_g)} g protein</span>
      </p>
    </div>
  );
}

function QuickStaples({ values, onChange }: { values: string[]; onChange: (v: string[]) => void }) {
  const [tab, setTab] = useState(STAPLE_GROUPS[0].id);
  const group = STAPLE_GROUPS.find((g) => g.id === tab) ?? STAPLE_GROUPS[0];
  const has = (n: string) => values.some((v) => v.toLowerCase() === n);
  return (
    <div className="mt-4 rounded-md border border-line bg-canvas/40">
      <div role="tablist" aria-label="Quick-add staples" className="flex border-b border-line">
        {STAPLE_GROUPS.map((g) => (
          <button
            key={g.id}
            type="button"
            role="tab"
            aria-selected={g.id === tab}
            onClick={() => setTab(g.id)}
            className={`min-h-11 flex-1 px-2 text-[12px] font-semibold transition-colors ${g.id === tab ? "border-b-2 border-terracotta text-ink" : "text-stone hover:text-ink"}`}
          >
            {g.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" aria-label={group.label} className="flex flex-wrap gap-1.5 p-3">
        {group.items.map((item) => {
          const on = has(item);
          return (
            <Pill key={item} pressed={on} testId={`staple-${item}`} onClick={() => onChange(on ? values.filter((v) => v.toLowerCase() !== item) : [...values, item])}>
              {item}
            </Pill>
          );
        })}
      </div>
    </div>
  );
}

function Macros({ daily, onChange }: { daily: DailyTargets; onChange: (d: DailyTargets) => void }) {
  const set = (k: keyof DailyTargets, v: number) => onChange({ ...daily, [k]: v });
  const bal = macroBalance(daily);
  const split = energySplit(daily);
  const tone = { ok: "text-sage", warn: "text-ochre-ink", conflict: "text-brick" }[bal.tone];
  const L = DAILY_LIMITS;
  return (
    <div className="space-y-4">
      <NumberField id="calories" label="Calories" unit="kcal" value={daily.calories} {...L.calories} onChange={(v) => set("calories", v)} swatch={MACRO_COLORS.kcal} />
      <NumberField id="protein" label="Protein" unit="g" value={daily.protein_g} {...L.protein_g} onChange={(v) => set("protein_g", v)} swatch={MACRO_COLORS.protein} />
      <NumberField id="carbs" label="Carbs" unit="g" value={daily.carbs_g} {...L.carbs_g} onChange={(v) => set("carbs_g", v)} swatch={MACRO_COLORS.carbs} />
      <NumberField id="fat" label="Fat" unit="g" value={daily.fat_g} {...L.fat_g} onChange={(v) => set("fat_g", v)} swatch={MACRO_COLORS.fat} />

      {/* Atwater ledger: shows the arithmetic, not just the verdict. */}
      <div className="rounded-md border border-line bg-surface p-3" data-testid="macro-ledger" aria-live="polite">
        <p className="num text-[12px] leading-relaxed text-stone">
          <span className="text-sage">{daily.protein_g} g × 4</span> + <span className="text-ochre-ink">{daily.carbs_g} g × 4</span> +{" "}
          <span className="text-slate">{daily.fat_g} g × 9</span> = <span className="font-semibold text-ink">{fmtInt(bal.macroKcal)} kcal</span>
        </p>
        <div className="mt-2 flex h-1.5 overflow-hidden rounded-full" aria-hidden>
          <span style={{ width: `${split.p}%`, background: MACRO_COLORS.protein }} />
          <span style={{ width: `${split.c}%`, background: MACRO_COLORS.carbs }} />
          <span style={{ width: `${split.f}%`, background: MACRO_COLORS.fat }} />
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <p className={`text-[12px] font-medium ${tone}`} data-testid="macro-balance">
            {bal.tone === "ok"
              ? `Macros match your calorie target (${signed(bal.deltaPct)}).`
              : bal.tone === "warn"
                ? `Macros add up to ${signed(bal.deltaPct)} vs ${fmtInt(daily.calories)} kcal.`
                : `Macros are ${signed(bal.deltaPct)} off ${fmtInt(daily.calories)} kcal. These can't all be met.`}
          </p>
          {bal.tone !== "ok" && (
            <button
              type="button"
              data-testid="match-calories"
              onClick={() => set("calories", Math.min(L.calories.max, Math.max(L.calories.min, Math.round(bal.macroKcal / 5) * 5)))}
              className="min-h-9 rounded border border-line-strong px-2 py-1 text-[12px] font-semibold hover:border-ink"
            >
              Set calories to <span className="num">{fmtInt(Math.round(bal.macroKcal / 5) * 5)}</span>
            </button>
          )}
        </div>
        <p className="num mt-1.5 text-[11px] text-stone">
          P {Math.round(split.p)}% / C {Math.round(split.c)}% / F {Math.round(split.f)}% of energy
        </p>
      </div>
    </div>
  );
}

/** The priority a goal preset implies (shared with the guest snap in MenuGoblinApp). */
export const presetPriority = (g: string): "protein" | "balance" => (g === "high_protein" || g === "weight_management" ? "protein" : "balance");

const signed = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(1)}%`;
