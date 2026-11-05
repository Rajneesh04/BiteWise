"use client";

import { Check } from "lucide-react";
import { useState } from "react";
import { useAccount } from "@/lib/account";
import { usageHint } from "@/lib/quota";
import {
  DAILY_LIMITS,
  GOAL_PRESETS,
  MIN_SLOTS,
  SLOTS,
  SLOT_LABEL,
  cadenceLabel,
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
import { CUISINES, DIETS, HIGH_SPEED_MINUTES, MAX_INGREDIENTS, RELAXED_MINUTES, STAPLE_GROUPS, generalPantry } from "@/lib/preferences";
import { REQUEST_MAX_CHARS, type StudioState } from "@/lib/studio";
import type { DailyTargets, FieldError, MealSlot, Preferences } from "@/lib/types";
import { LockChip } from "./Account";
import { NumberField, Pill, Segmented, Step, Stepper, btnPrimary, btnQuiet } from "./controls";
import TermInput from "./TermInput";

export const MACRO_COLORS = { kcal: "#1c1b18", protein: "#4a6b53", carbs: "#d49a35", fat: "#3b5266" };

export default function InputStudio({
  prefs,
  onPrefs,
  studio,
  onStudio,
  onSubmit,
  submitting,
  fieldErrors,
}: {
  prefs: Preferences;
  onPrefs: (p: Preferences) => void;
  studio: StudioState;
  onStudio: (s: StudioState) => void;
  onSubmit: () => void;
  submitting: boolean;
  fieldErrors: FieldError[];
}) {
  const set = <K extends keyof Preferences>(k: K, v: Preferences[K]) => onPrefs({ ...prefs, [k]: v });
  const { me, can, gate, openSignIn, maxSlots } = useAccount();
  const customAllowed = can("custom_targets");
  const cuisinesAllowed = can("cuisines");
  const requestsAllowed = can("special_requests");
  const errorsFor = (prefix: string) => fieldErrors.filter((e) => e.field.startsWith(prefix));
  const week = studio.mode === "week";
  const noIngredients = prefs.ingredients.length === 0;
  const tooFewSlots = week && studio.mealSlots.length < MIN_SLOTS;

  // Steps open one at a time; collapsed steps show a summary, so the whole set stays in view.
  const steps = [week ? "cadence" : "slot", "pantry", "goal", "macros", "diet", "request", "exclusions"] as const;
  type StepId = (typeof steps)[number];
  const [open, setOpen] = useState<StepId | null>(steps[0]);
  const [seen, setSeen] = useState<Set<string>>(() => new Set([steps[0]]));
  const show = (id: StepId | null) => {
    setOpen(id);
    if (id) setSeen((v) => new Set(v).add(id));
  };
  const toggle = (id: StepId) => show(open === id ? null : id);
  const next = (id: StepId) => show(steps[steps.indexOf(id) + 1] ?? null);
  const step = (id: StepId) => ({
    id,
    number: steps.indexOf(id) + 1,
    open: open === id,
    done: seen.has(id),
    onToggle: () => toggle(id),
    onNext: steps.indexOf(id) < steps.length - 1 ? () => next(id) : undefined,
    nextLabel: STEP_TITLE[steps[steps.indexOf(id) + 1] as StepId] as string | undefined,
  });
  // Open the step with the first field error (adjusting state during render, not in an effect).
  const [errorsShown, setErrorsShown] = useState(fieldErrors);
  if (errorsShown !== fieldErrors) {
    setErrorsShown(fieldErrors);
    const target = fieldErrors.length ? stepForField(fieldErrors[0].field, week) : null;
    if (target) show(target as StepId);
  }
  // Switching modes swaps the first step.
  if (open === "cadence" && !week) show("slot");
  if (open === "slot" && week) show("cadence");

  const preset = GOAL_PRESETS.find((g) => g.value === prefs.goal);
  const dietLabel = DIETS.find((d) => d.value === prefs.diet)?.label ?? "";
  const cuisineLabel =
    cuisinesAllowed && prefs.cuisines.length ? prefs.cuisines.map((c) => CUISINES.find((x) => x.value === c)?.label ?? c).join(", ") : "Any cuisine";
  const hint = usageHint(me, week ? "week" : "dish");
  const exclusionCount = prefs.allergies.length + prefs.avoid.length;

  return (
    <form
      id="studio"
      aria-label="Input studio"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!noIngredients && !tooFewSlots) onSubmit();
      }}
      className="flex min-h-full flex-col"
    >
      <div className="flex-1 px-5 pb-6 pt-5 sm:px-6">
        <Segmented
          label="Planning mode"
          name="mode"
          size="lg"
          value={studio.mode}
          onChange={(mode) => onStudio({ ...studio, mode })}
          options={[
            { value: "week", label: "7-Day Menu Architect", hint: "Full week, every meal" },
            { value: "single", label: "Single Dish", hint: "3 ideas for one meal" },
          ]}
        />

        <div className="mt-5">
          {week ? (
            <Step
              {...step("cadence")}
              title={STEP_TITLE.cadence}
              summary={cadenceLabel(studio.mealSlots)}
              attention={tooFewSlots}
              aside={<span className="text-[12px] text-stone">At least {MIN_SLOTS} a day</span>}
            >
              <Cadence studio={studio} onStudio={onStudio} maxSlots={maxSlots} onLocked={() => openSignIn("max_slots")} />
              {errorsFor("meal_slots").map((e) => (
                <FieldMsg key={e.message}>{e.message}</FieldMsg>
              ))}
            </Step>
          ) : (
            <Step {...step("slot")} title={STEP_TITLE.slot} summary={SLOT_LABEL[studio.singleSlot]}>
              <SingleSlot studio={studio} onStudio={onStudio} />
            </Step>
          )}

          <Step
            {...step("pantry")}
            title={STEP_TITLE.pantry}
            attention={noIngredients}
            summary={
              noIngredients
                ? "Required: add at least one ingredient"
                : `${prefs.ingredients.slice(0, 4).join(", ")}${prefs.ingredients.length > 4 ? ` +${prefs.ingredients.length - 4} more` : ""}`
            }
          >
            <TermInput
              id="ingredients"
              label="Ingredients you have"
              values={prefs.ingredients}
              onChange={(v) => set("ingredients", v)}
              placeholder="paneer, spinach, rice…"
              hint="Separate with commas or press Enter. Tap a chip to edit it."
            />
            {errorsFor("ingredients").map((e) => (
              <FieldMsg key={e.message}>Ingredients: {e.message}</FieldMsg>
            ))}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                className={btnQuiet}
                data-testid="add-general-pantry"
                disabled={prefs.ingredients.length >= MAX_INGREDIENTS}
                onClick={() => set("ingredients", generalPantry(prefs.ingredients, prefs.diet, [...prefs.allergies, ...prefs.avoid]))}
              >
                <Check className="size-4" /> Add an everyday Indian pantry
              </button>
              {prefs.ingredients.length > 0 && (
                <button type="button" className={btnQuiet} data-testid="clear-ingredients" onClick={() => set("ingredients", [])}>
                  Clear all
                </button>
              )}
              <span className="num ml-auto text-[11px] text-stone">
                {prefs.ingredients.length} / {MAX_INGREDIENTS}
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
          </Step>

          <Step {...step("goal")} title={STEP_TITLE.goal} summary={preset && preset.value !== "custom" ? `${preset.label} · ${preset.hint}` : "Custom targets"}>
            <Segmented<GoalPreset>
              label="Goal preset"
              name="goal"
              value={(GOAL_PRESETS.some((g) => g.value === prefs.goal) ? prefs.goal : "custom") as GoalPreset}
              onChange={(g) => {
                const preset = GOAL_PRESETS.find((x) => x.value === g);
                onPrefs({ ...prefs, goal: g });
                if (preset?.daily) onStudio({ ...studio, daily: preset.daily, priority: presetPriority(g) });
              }}
              options={GOAL_PRESETS.map((g) => ({ value: g.value, label: g.label, hint: g.hint }))}
              locked={customAllowed ? [] : ["custom"]}
              onLocked={() => gate("custom_targets")}
            />
            <p className="mt-2 text-[12px] leading-relaxed text-stone">
              {customAllowed ? "Presets fill in starting numbers per person per day. Adjust them below to fit you." : "Presets set the numbers per person per day."}
            </p>
          </Step>

          <Step
            {...step("macros")}
            title={STEP_TITLE.macros}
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
            {errorsFor("daily_targets").map((e) => (
              <FieldMsg key={e.field}>{e.message}</FieldMsg>
            ))}
            {customAllowed && (
            <div className="mt-4">
              <p className="mb-1.5 text-[13px] font-semibold">When a dish can&apos;t hit every number, favour</p>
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
          </Step>

          <Step
            {...step("diet")}
            title={STEP_TITLE.diet}
            summary={`${dietLabel} · ${cuisineLabel} · ${prefs.max_cook_minutes} min · ${prefs.servings} ${prefs.servings === 1 ? "person" : "people"}`}
          >
            <p className="mb-2 text-[13px] font-semibold">Diet</p>
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Diet">
              {DIETS.map((d) => (
                <Pill key={d.value} pressed={prefs.diet === d.value} onClick={() => set("diet", d.value)} testId={`diet-${d.value}`}>
                  {d.label}
                </Pill>
              ))}
            </div>
            <p className="mb-2 mt-4 text-[13px] font-semibold">Cuisine styles</p>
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
              <Pill
                pressed={prefs.max_cook_minutes <= HIGH_SPEED_MINUTES}
                testId="cuisine-high-speed"
                onClick={() => set("max_cook_minutes", prefs.max_cook_minutes <= HIGH_SPEED_MINUTES ? RELAXED_MINUTES : HIGH_SPEED_MINUTES)}
              >
                High-Speed, under 20 min
              </Pill>
            </div>
            <p className="mt-2 text-[12px] text-stone">
              {!cuisinesAllowed
                ? "Sign in to pick cuisine styles."
                : prefs.cuisines.length === 0
                  ? "No style picked: any cuisine."
                  : "The week rotates through the styles you pick."}{" "}
              Cooking time limit:{" "}
              <span className="num text-ink">{prefs.max_cook_minutes} min</span> per meal.
            </p>
            <div className="mt-4">
              <Stepper id="servings" label="Cooking for" value={prefs.servings} min={1} max={8} onChange={(v) => set("servings", v)} suffix={prefs.servings === 1 ? "person" : "people"} />
            </div>
          </Step>

          <Step
            {...step("request")}
            title={STEP_TITLE.request}
            summary={!requestsAllowed ? "Sign in to add requests" : studio.request.trim() ? `“${studio.request.trim()}”` : "None (optional)"}
            aside={<span className="text-[12px] text-stone">Optional</span>}
          >
            {!requestsAllowed ? (
              <div data-testid="request-locked">
                <p className="mb-2 text-[13px] text-stone">Name dishes, days or things to skip, and MenuGoblin plans around them.</p>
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
            <div className="mt-1 flex justify-between gap-3 text-[11px] text-stone">
              <span>Name dishes, days or things to skip. Your diet, allergies and time limit still apply.</span>
              <span className="num shrink-0">
                {studio.request.length}/{REQUEST_MAX_CHARS}
              </span>
            </div>
            </>
            )}
            {errorsFor("request").map((e) => (
              <FieldMsg key={e.message}>{e.message}</FieldMsg>
            ))}
          </Step>

          <Step
            {...step("exclusions")}
            title={STEP_TITLE.exclusions}
            summary={
              exclusionCount === 0
                ? "None"
                : [prefs.allergies.length && `Allergies: ${prefs.allergies.join(", ")}`, prefs.avoid.length && `Leaving out: ${prefs.avoid.join(", ")}`].filter(Boolean).join(" · ")
            }
          >
            <div className="space-y-4">
              <TermInput id="allergies" label="Allergies" tone="exclude" values={prefs.allergies} onChange={(v) => set("allergies", v)} placeholder="peanuts, dairy, gluten…" hint="Matched against ingredient families, e.g. dairy also excludes paneer and ghee." />
              <TermInput id="avoid" label="Foods to leave out" tone="exclude" values={prefs.avoid} onChange={(v) => set("avoid", v)} placeholder="mushrooms, eggplant…" />
            </div>
            <p className="mt-3 text-[12px] leading-relaxed text-stone">
              Dishes containing these are rejected, but allergen safety can&apos;t be guaranteed. Check labels. MenuGoblin is meal-planning help, not medical advice.
            </p>
          </Step>
        </div>
      </div>

      <div className="sticky bottom-0 z-10 border-t border-line bg-canvas px-5 py-3.5 sm:px-6">
        {(noIngredients || tooFewSlots) && (
          <p className="mb-2 text-[12px] text-stone">{noIngredients ? "Add at least one ingredient to start." : `Pick at least ${MIN_SLOTS} meals per day.`}</p>
        )}
        <button type="submit" disabled={submitting || noIngredients || tooFewSlots} data-testid="generate" className={`${btnPrimary} w-full py-3 text-[15px]`}>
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

const STEP_TITLE = {
  cadence: "Meal cadence",
  slot: "Which meal?",
  pantry: "Pantry",
  goal: "Goal",
  macros: "Daily macros",
  diet: "Diet & style",
  request: "Special requests",
  exclusions: "Exclusions",
} as const;

/** The step holding a backend field error. */
function stepForField(field: string, week: boolean): keyof typeof STEP_TITLE | null {
  if (field.startsWith("meal_slots")) return week ? "cadence" : "slot";
  if (field.startsWith("ingredients")) return "pantry";
  if (field.startsWith("daily_targets") || field.startsWith("targets")) return "macros";
  if (field.startsWith("request")) return "request";
  if (field.startsWith("allergies") || field.startsWith("avoid")) return "exclusions";
  if (["diet", "cuisine", "max_cook_minutes", "servings"].some((f) => field.startsWith(f))) return "diet";
  return null;
}

function FieldMsg({ children }: { children: React.ReactNode }) {
  return (
    <p className="mt-2 text-[12px] font-medium text-brick" role="alert">
      {children}
    </p>
  );
}

function Cadence({ studio, onStudio, maxSlots, onLocked }: { studio: StudioState; onStudio: (s: StudioState) => void; maxSlots: number; onLocked: () => void }) {
  const selected = studio.mealSlots;
  const pct = sharePercents(selected);
  const shares = slotShares(selected);
  const toggle = (slot: MealSlot) => {
    const on = selected.includes(slot);
    if (on && selected.length <= MIN_SLOTS) return;
    onStudio({ ...studio, mealSlots: normalizeSlots(on ? selected.filter((s) => s !== slot) : [...selected, slot]) });
  };
  return (
    <div>
      <div className="flex flex-wrap gap-1.5">
        {SLOTS.map((s) => {
          const on = selected.includes(s.value);
          const locked = on && selected.length <= MIN_SLOTS;
          const tierLocked = !on && selected.length >= maxSlots;
          return (
            <Pill
              key={s.value}
              pressed={on}
              onClick={() => toggle(s.value)}
              locked={tierLocked}
              onLocked={onLocked}
              disabled={locked}
              title={locked ? `Keep at least ${MIN_SLOTS} meals per day` : undefined}
              testId={`slot-${s.value}`}
            >
              {on && <Check className="-ml-0.5 mr-1 inline size-3.5" aria-hidden />}
              {s.label}
            </Pill>
          );
        })}
      </div>

      {/* Distribution ruler: one segment per selected slot, width = its share of the day. */}
      <div className="mt-4" data-testid="cadence-split">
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
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Meal">
        {SLOTS.map((s) => (
          <Pill key={s.value} pressed={studio.singleSlot === s.value} onClick={() => onStudio({ ...studio, singleSlot: s.value })} testId={`single-${s.value}`}>
            {s.label}
          </Pill>
        ))}
      </div>
      <p className="mt-3 text-[12px] leading-relaxed text-stone">
        Sized as this meal&apos;s share of your daily macros: <span className="num text-ink">{fmtInt(t.calories)} kcal</span>,{" "}
        <span className="num text-sage">{Math.round(t.protein_g)} g protein</span>, <span className="num text-ochre-ink">{Math.round(t.carbs_g ?? 0)} g carbs</span>,{" "}
        <span className="num text-slate">{Math.round(t.fat_g ?? 0)} g fat</span>.
      </p>
    </div>
  );
}

function QuickStaples({ values, onChange }: { values: string[]; onChange: (v: string[]) => void }) {
  const [tab, setTab] = useState(STAPLE_GROUPS[0].id);
  const group = STAPLE_GROUPS.find((g) => g.id === tab) ?? STAPLE_GROUPS[0];
  const has = (n: string) => values.some((v) => v.toLowerCase() === n);
  return (
    <div className="mt-4 rounded-md border border-line bg-surface">
      <div role="tablist" aria-label="Quick-add staples" className="flex border-b border-line">
        {STAPLE_GROUPS.map((g) => (
          <button
            key={g.id}
            type="button"
            role="tab"
            aria-selected={g.id === tab}
            onClick={() => setTab(g.id)}
            className={`flex-1 px-2 py-2 text-[12px] font-semibold transition-colors ${g.id === tab ? "border-b-2 border-terracotta text-ink" : "text-stone hover:text-ink"}`}
          >
            {g.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" className="flex flex-wrap gap-1.5 p-3">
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
              className="rounded border border-line-strong px-2 py-1 text-[12px] font-semibold hover:border-ink"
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
