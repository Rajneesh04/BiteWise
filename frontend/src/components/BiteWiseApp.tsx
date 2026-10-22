"use client";

import Image from "next/image";
import {
  AlertTriangle,
  Calendar,
  ChefHat,
  ChevronLeft,
  ChevronRight,
  Grid,
  Heart,
  LayoutList,
  RefreshCw,
  ShoppingCart,
  SlidersHorizontal,
  Sparkles,
  WifiOff,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { HERO_IMAGE, assignImages } from "@/lib/images";
import { DEFAULT_PREFERENCES, hydratePreferences } from "@/lib/preferences";
import { loadPreferences, loadSaved, removeSaved, saveRecipe, storePreferences, updateSaved } from "@/lib/storage";
import type { FieldError, HealthResponse, Menu, Preferences, Recipe, SavedRecipe } from "@/lib/types";
import { DAY_NAMES, buildWeeklyGroceryPlan } from "@/lib/grocery";
import Goblin from "./Goblin";
import LoadingKitchen from "./LoadingKitchen";
import PreferencesForm from "./PreferencesForm";
import RecipeCard from "./RecipeCard";
import SavedDrawer from "./SavedDrawer";
import SwapDialog from "./SwapDialog";
import WeeklyGroceryHub from "./WeeklyGroceryHub";

type View = "form" | "menu";

export default function BiteWiseApp() {
  const [prefs, setPrefs] = useState<Preferences>(DEFAULT_PREFERENCES);
  const [hydrated, setHydrated] = useState(false);
  const [view, setView] = useState<View>("form");
  const [plannerMode, setPlannerMode] = useState<"quick" | "weekly">("quick");
  const [daysCount, setDaysCount] = useState<5 | 7>(7);
  const [activeDayIndex, setActiveDayIndex] = useState(0);
  const [weeklyViewMode, setWeeklyViewMode] = useState<"focus" | "grid">("focus");
  const [showGroceryHub, setShowGroceryHub] = useState(false);

  const [menu, setMenu] = useState<Menu | null>(null);
  const [menuPrefs, setMenuPrefs] = useState<Preferences | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldError[]>([]);
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const [cardErrors, setCardErrors] = useState<Record<string, string>>({});
  const [swapping, setSwapping] = useState<Recipe | null>(null);
  const [saved, setSaved] = useState<SavedRecipe[]>([]);
  const [showSaved, setShowSaved] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [health, setHealth] = useState<HealthResponse | null | "loading">("loading");
  const [images, setImages] = useState<Record<string, string>>({});
  const variation = useRef(0);
  const topRef = useRef<HTMLDivElement>(null);

  // Browser-only state is restored after mount to keep server and client HTML identical.
  useEffect(() => {
    setPrefs(hydratePreferences(loadPreferences()));
    setSaved(loadSaved());
    setHydrated(true);
    api.health().then(setHealth);
  }, []);

  useEffect(() => {
    if (menu) setImages((prev) => assignImages(prev, menu.recipes));
  }, [menu]);

  useEffect(() => {
    if (hydrated) storePreferences(prefs);
  }, [prefs, hydrated]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(t);
  }, [toast]);

  const scrollTop = () => topRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });

  const generate = useCallback(
    async (avoid: string[] = []) => {
      setLoading(true);
      setError(null);
      setFieldErrors([]);
      setView("menu");
      scrollTop();
      variation.current += 1;
      const count = plannerMode === "weekly" ? daysCount : 3;
      try {
        const m = await api.createMenu(prefs, avoid, variation.current, count);
        setMenu(m);
        setMenuPrefs(prefs);
        setActiveDayIndex(0);
        setCardErrors({});
      } catch (e) {
        const err = e instanceof ApiError ? e : new ApiError("Something went wrong.", 0, "unknown");
        setError(err.message);
        setFieldErrors(err.fields);
        if (err.fields.length) setView("form");
        if (!menu) setView("form");
      } finally {
        setLoading(false);
      }
    },
    [prefs, menu, plannerMode, daysCount],
  );

  const setBusy = (id: string, on: boolean) =>
    setBusyIds((s) => {
      const n = new Set(s);
      if (on) n.add(id);
      else n.delete(id);
      return n;
    });

  const regenerate = async (recipe: Recipe) => {
    if (!menu || !menuPrefs) return;
    setBusy(recipe.id, true);
    setCardErrors((c) => {
      const next = { ...c };
      delete next[recipe.id];
      return next;
    });
    variation.current += 1;
    try {
      const fresh = await api.regenerate(recipe.id, menuPrefs, menu.recipes.map((r) => r.name), variation.current);
      // Replace only this card; the other cards stay exactly as they were.
      setMenu((m) => (m ? { ...m, recipes: m.recipes.map((r) => (r.id === recipe.id ? fresh : r)) } : m));
      setToast(`Swapped in ${fresh.name}`);
    } catch (e) {
      setCardErrors((c) => ({ ...c, [recipe.id]: e instanceof ApiError ? e.message : "Couldn't regenerate." }));
    } finally {
      setBusy(recipe.id, false);
    }
  };

  const toggleSave = (recipe: Recipe) => {
    if (saved.some((s) => s.recipe.id === recipe.id)) {
      setSaved((s) => removeSaved(s, recipe.id));
      setToast("Removed from saved recipes");
    } else {
      setSaved((s) => saveRecipe(s, recipe));
      setToast(`Saved ${recipe.name}`);
    }
  };

  const onSwapped = (updated: Recipe, from: string, to: string) => {
    setMenu((m) => (m ? { ...m, recipes: m.recipes.map((r) => (r.id === updated.id ? updated : r)) } : m));
    setSaved((s) => updateSaved(s, updated));
    setSwapping(null);
    setToast(`Swapped ${from} for ${to}. Nutrition recalculated.`);
  };

  const healthy = health !== "loading" && health !== null;
  const demo = (menu?.source.mode ?? (healthy ? health.generator.mode : null)) === "demo";

  // Weekly stats
  const isWeekly = plannerMode === "weekly" && (menu?.recipes.length ?? 0) > 3;
  const avgKcal = menu?.recipes.length
    ? Math.round(menu.recipes.reduce((sum, r) => sum + r.nutrition.per_serving.calories, 0) / menu.recipes.length)
    : 0;
  const avgProtein = menu?.recipes.length
    ? Math.round(menu.recipes.reduce((sum, r) => sum + r.nutrition.per_serving.protein_g, 0) / menu.recipes.length)
    : 0;
  const onTargetCount = menu?.recipes.filter(
    (r) => r.target_check.status === "on_target" || r.target_check.status === "near_target",
  ).length ?? 0;

  const groceryPlan = menu ? buildWeeklyGroceryPlan(menu.recipes, prefs.ingredients) : null;

  return (
    <div ref={topRef} className="mx-auto w-full max-w-6xl flex-1 px-4 pb-16 sm:px-6">
      <header className="flex items-center justify-between gap-3 py-3.5 border-b border-line/60 mb-1">
        <button type="button" onClick={() => setView("form")} className="flex items-center gap-2 group" aria-label="BiteWise home">
          <Goblin className="size-8 sm:size-9 transition group-hover:scale-105" />
          <div className="flex flex-col text-left">
            <span className="font-display text-xl sm:text-2xl font-bold tracking-tight text-ink leading-tight">
              Bite<span className="text-leaf">Wise</span>
            </span>
            <span className="text-[9px] sm:text-[10px] uppercase font-bold tracking-widest text-ink-soft/70">
              Smart Meal Architect
            </span>
          </div>
        </button>

        <div className="flex items-center gap-2">
          <StatusPill health={health} />
          <button
            type="button"
            onClick={() => setShowSaved(true)}
            data-testid="open-saved"
            className="inline-flex items-center gap-1.5 rounded-full border border-line bg-paper px-3 py-1.5 text-xs sm:text-sm font-semibold shadow-sm transition hover:border-carrot hover:shadow-md"
          >
            <Heart className={`size-3.5 sm:size-4 ${saved.length ? "fill-carrot text-carrot" : ""}`} />
            <span className="hidden sm:inline">Saved</span>
            <span className="rounded-full bg-cream-deep px-1.5 py-0.2 text-[11px] tabular-nums" data-testid="saved-count">
              {saved.length}
            </span>
          </button>
        </div>
      </header>

      {view === "form" && (
        <>
          <section className="mb-4 sm:mb-5 grid items-center gap-4 pt-2 md:grid-cols-[1.3fr_1fr] md:gap-6">
            <div>
              <div className="mb-2 flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 rounded-full bg-leaf-soft px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-leaf-dark">
                  <ChefHat className="size-3" /> Macro-verified kitchen
                </span>
                <span className="rounded-full bg-carrot-soft px-2 py-0.5 text-[11px] font-semibold text-carrot-dark">
                  Atwater Math · Zero Guesses
                </span>
              </div>
              <h1 className="font-display text-3xl font-semibold leading-tight tracking-tight sm:text-4xl lg:text-[2.6rem]">
                What&apos;s cooking, <span className="italic text-carrot">human?</span>
              </h1>
              <p className="mt-1.5 max-w-lg text-xs sm:text-sm leading-relaxed text-ink-soft">
                Turn pantry staples into 3 quick dinner ideas or an entire 7-day weekly meal plan with deterministic macro calculations and consolidated grocery crossover.
              </p>
            </div>
            <div className="relative mx-auto h-28 sm:h-36 w-full max-w-xs sm:max-w-sm md:max-w-none">
              <div className="absolute inset-0 rotate-1 rounded-2xl bg-carrot-soft/70 shadow-sm" />
              <div className="absolute inset-0 -rotate-1 overflow-hidden rounded-2xl border-2 border-paper shadow-sm">
                <Image src={HERO_IMAGE} alt="A colourful home-cooked spread of eggs, greens and avocado" fill priority sizes="(min-width: 768px) 30vw, 85vw" className="object-cover" />
              </div>
              <div className="absolute -bottom-2 -left-2 rotate-[-2deg] rounded-xl border border-line/60 bg-paper/95 px-2.5 py-1 font-display text-[11px] sm:text-xs font-semibold shadow-sm backdrop-blur">
                {plannerMode === "weekly" ? `📅 ${daysCount} Days Planned · Smart Crossover` : "⚡ 3 Instant Meals · Real Macros"}
              </div>
            </div>
          </section>

          {error && <Banner tone="error" message={error} onDismiss={() => setError(null)} />}
          <PreferencesForm
            prefs={prefs}
            plannerMode={plannerMode}
            daysCount={daysCount}
            onModeChange={setPlannerMode}
            onDaysChange={setDaysCount}
            onChange={setPrefs}
            onSubmit={() => generate()}
            submitting={loading}
            fieldErrors={fieldErrors}
          />
        </>
      )}

      {view === "menu" && (
        <section aria-labelledby="menu-title" className="pt-1 space-y-4 sm:space-y-5">
          {/* Top Bar with Mode Context */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between border-b border-line/60 pb-3.5">
            <div>
              <div className="flex items-center gap-2 mb-1">
                <span className="rounded-full bg-leaf-soft px-2.5 py-0.5 text-[11px] font-semibold text-leaf-dark">
                  {isWeekly ? `📅 ${menu?.recipes.length}-Day Weekly Meal Plan` : "⚡ Quick 3 Meals"}
                </span>
                {menuPrefs && (
                  <span className="text-xs text-ink-soft">
                    Target: {menuPrefs.targets.calories} kcal · {menuPrefs.targets.protein_g}g protein
                  </span>
                )}
              </div>
              <h1 id="menu-title" className="font-display text-2xl font-semibold tracking-tight sm:text-3xl text-ink">
                {isWeekly ? "Your Weekly Plan" : "Tonight's Menu"}
              </h1>
              {menuPrefs && <PrefSummary prefs={menuPrefs} />}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {isWeekly && (
                <button
                  type="button"
                  onClick={() => setShowGroceryHub(true)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-leaf bg-leaf-soft px-3.5 py-2 text-xs sm:text-sm font-semibold text-leaf-dark shadow-sm transition hover:bg-leaf hover:text-white"
                >
                  <ShoppingCart className="size-3.5 sm:size-4" /> Smart Grocery List
                  {groceryPlan && (
                    <span className="rounded-full bg-leaf-dark px-1.5 py-0.2 text-[11px] text-white">
                      {groceryPlan.toBuyCount} to buy
                    </span>
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={() => setView("form")}
                className="inline-flex items-center gap-1.5 rounded-full border border-line bg-paper px-3.5 py-2 text-xs sm:text-sm font-semibold text-ink transition hover:border-leaf"
              >
                <SlidersHorizontal className="size-3.5 sm:size-4" /> Preferences
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={() => generate(menu?.recipes.map((r) => r.name) ?? [])}
                className="inline-flex items-center gap-1.5 rounded-full bg-carrot px-4 py-2 text-xs sm:text-sm font-semibold text-white shadow-sm transition hover:bg-carrot-dark disabled:opacity-50"
              >
                <RefreshCw className={`size-3.5 sm:size-4 ${loading ? "animate-spin" : ""}`} /> New Plan
              </button>
            </div>
          </div>

          {/* Weekly Dashboard Analytics */}
          {isWeekly && menu && !loading && (
            <div className="rounded-2xl border border-line bg-paper p-3.5 sm:p-4 shadow-sm space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex items-center gap-2">
                  <span className="font-display text-base font-bold text-ink">Weekly Nutrition & Grocery Overview</span>
                  <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                    {onTargetCount}/{menu.recipes.length} Days On Target
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setWeeklyViewMode("focus")}
                    className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold transition ${
                      weeklyViewMode === "focus" ? "bg-ink text-white" : "border border-line bg-white text-ink-soft hover:text-ink"
                    }`}
                  >
                    <Calendar className="size-3" /> Day Focus
                  </button>
                  <button
                    type="button"
                    onClick={() => setWeeklyViewMode("grid")}
                    className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold transition ${
                      weeklyViewMode === "grid" ? "bg-ink text-white" : "border border-line bg-white text-ink-soft hover:text-ink"
                    }`}
                  >
                    <Grid className="size-3" /> View All Days
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 text-center">
                <div className="rounded-xl border border-line/60 bg-cream-deep/40 p-2 sm:p-2.5">
                  <span className="block text-[10px] font-semibold uppercase text-ink-soft">Daily Avg Kcal</span>
                  <span className="font-display text-xl sm:text-2xl font-bold text-leaf-dark tabular-nums">{avgKcal}</span>
                  <span className="block text-[10px] text-ink-soft">Goal: {menuPrefs?.targets.calories} kcal</span>
                </div>
                <div className="rounded-xl border border-line/60 bg-cream-deep/40 p-2 sm:p-2.5">
                  <span className="block text-[10px] font-semibold uppercase text-ink-soft">Daily Avg Protein</span>
                  <span className="font-display text-xl sm:text-2xl font-bold text-leaf-dark tabular-nums">{avgProtein}g</span>
                  <span className="block text-[10px] text-ink-soft">Goal: {menuPrefs?.targets.protein_g}g</span>
                </div>
                <div className="rounded-xl border border-line/60 bg-cream-deep/40 p-2 sm:p-2.5">
                  <span className="block text-[10px] font-semibold uppercase text-ink-soft">Planned Dinners</span>
                  <span className="font-display text-xl sm:text-2xl font-bold text-ink tabular-nums">{menu.recipes.length} Meals</span>
                  <span className="block text-[10px] text-ink-soft">Zero repeated recipes</span>
                </div>
                <div className="rounded-xl border border-line/60 bg-cream-deep/40 p-2 sm:p-2.5">
                  <span className="block text-[10px] font-semibold uppercase text-ink-soft">Pantry Match</span>
                  <span className="font-display text-xl sm:text-2xl font-bold text-carrot-dark tabular-nums">
                    {groceryPlan?.pantryEfficiencyPct}%
                  </span>
                  <span className="block text-[10px] text-ink-soft">
                    {groceryPlan?.stockedPantryCount} of {groceryPlan?.totalItemsCount} items stocked
                  </span>
                </div>
              </div>

              {/* Day Pills Bar */}
              <div className="border-t border-line/60 pt-2.5">
                <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none">
                  {menu.recipes.map((rec, i) => {
                    const dayLabel = DAY_NAMES[i] ?? `Day ${i + 1}`;
                    const active = i === activeDayIndex;
                    return (
                      <button
                        key={rec.id}
                        type="button"
                        onClick={() => {
                          setActiveDayIndex(i);
                          setWeeklyViewMode("focus");
                        }}
                        className={`flex shrink-0 flex-col items-start gap-0.5 rounded-xl border px-3 py-1.5 text-left transition ${
                          active
                            ? "border-leaf bg-leaf text-white shadow-sm ring-2 ring-leaf/30"
                            : "border-line bg-white/80 hover:border-leaf/50"
                        }`}
                      >
                        <span className={`text-xs font-bold ${active ? "text-white" : "text-ink"}`}>
                          {dayLabel.slice(0, 3)}
                        </span>
                        <span className={`text-[10px] tabular-nums ${active ? "text-white/80" : "text-ink-soft"}`}>
                          {Math.round(rec.nutrition.per_serving.calories)} kcal
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {demo && !loading && (
            <Banner
              tone="info"
              message="Demo mode: Sample recipes adapted from verified templates. Set ANTHROPIC_API_KEY or OPENAI_API_KEY on the backend to activate live Claude generation."
            />
          )}
          {error && menu && <Banner tone="error" message={error} onDismiss={() => setError(null)} />}
          {!loading && menu?.warnings.map((w) => <Banner key={w} tone="warn" message={w} />)}

          {loading ? (
            <LoadingKitchen />
          ) : menu ? (
            <>
              {/* Focused Day View for Weekly Planner */}
              {isWeekly && weeklyViewMode === "focus" && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold uppercase tracking-wider text-carrot-dark">
                        {DAY_NAMES[activeDayIndex] ?? `Day ${activeDayIndex + 1}`} Recipe
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={activeDayIndex === 0}
                        onClick={() => setActiveDayIndex((prev) => Math.max(0, prev - 1))}
                        className="inline-flex items-center gap-1 rounded-full border border-line bg-white px-3 py-1.5 text-xs font-semibold text-ink transition hover:border-leaf disabled:opacity-40"
                      >
                        <ChevronLeft className="size-4" /> Previous
                      </button>
                      <button
                        type="button"
                        disabled={activeDayIndex === menu.recipes.length - 1}
                        onClick={() => setActiveDayIndex((prev) => Math.min(menu.recipes.length - 1, prev + 1))}
                        className="inline-flex items-center gap-1 rounded-full border border-line bg-white px-3 py-1.5 text-xs font-semibold text-ink transition hover:border-leaf disabled:opacity-40"
                      >
                        Next <ChevronRight className="size-4" />
                      </button>
                    </div>
                  </div>

                  <div className="max-w-2xl mx-auto">
                    {(() => {
                      const currentRecipe = menu.recipes[activeDayIndex] ?? menu.recipes[0];
                      return (
                        <div key={currentRecipe.id} className="flex flex-col gap-2">
                          <RecipeCard
                            recipe={currentRecipe}
                            index={activeDayIndex}
                            image={images[currentRecipe.id]}
                            dayLabel={DAY_NAMES[activeDayIndex]}
                            saved={saved.some((s) => s.recipe.id === currentRecipe.id)}
                            busy={busyIds.has(currentRecipe.id)}
                            onToggleSave={() => toggleSave(currentRecipe)}
                            onRegenerate={() => regenerate(currentRecipe)}
                            onSwap={() => setSwapping(currentRecipe)}
                          />
                          {cardErrors[currentRecipe.id] && (
                            <p className="rounded-2xl bg-tomato-soft px-3 py-2 text-sm text-tomato" role="alert">
                              {cardErrors[currentRecipe.id]}
                            </p>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                </div>
              )}

              {/* Grid View for Weekly Planner OR Standard Quick 3 View */}
              {(!isWeekly || weeklyViewMode === "grid") && (
                <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3" data-testid="menu-grid">
                  {menu.recipes.map((r, i) => (
                    <div key={r.id} className="flex flex-col gap-2">
                      <RecipeCard
                        recipe={r}
                        index={i}
                        image={images[r.id]}
                        dayLabel={isWeekly ? DAY_NAMES[i] : undefined}
                        saved={saved.some((s) => s.recipe.id === r.id)}
                        busy={busyIds.has(r.id)}
                        onToggleSave={() => toggleSave(r)}
                        onRegenerate={() => regenerate(r)}
                        onSwap={() => setSwapping(r)}
                      />
                      {cardErrors[r.id] && (
                        <p className="rounded-2xl bg-tomato-soft px-3 py-2 text-sm text-tomato" role="alert">
                          {cardErrors[r.id]}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <EmptyMenu onBack={() => setView("form")} />
          )}

          <p className="mt-8 text-center text-xs text-ink-soft">
            Nutrition values are deterministic calculations from verified ingredient databases. BiteWise offers meal-planning guidance, not medical dietary advice.
          </p>
        </section>
      )}

      {/* Ingredient Swap Modal */}
      {swapping && menuPrefs && <SwapDialog recipe={swapping} prefs={menuPrefs} onClose={() => setSwapping(null)} onSwapped={onSwapped} />}

      {/* Saved Drawer */}
      {showSaved && <SavedDrawer saved={saved} onClose={() => setShowSaved(false)} onRemove={(id) => setSaved((s) => removeSaved(s, id))} />}

      {/* Smart Weekly Grocery Checklist Hub */}
      {showGroceryHub && menu && (
        <WeeklyGroceryHub
          recipes={menu.recipes}
          pantryItems={prefs.ingredients}
          onClose={() => setShowGroceryHub(false)}
        />
      )}

      {toast && (
        <div role="status" className="fixed bottom-24 left-1/2 z-[60] -translate-x-1/2 rounded-full bg-ink px-5 py-3 text-sm font-semibold text-cream shadow-[var(--shadow-lift)] motion-safe:animate-rise sm:bottom-8">
          {toast}
        </div>
      )}

      <footer className="mt-16 text-center text-xs text-ink-soft">
        Photos from{" "}
        <a className="underline" href="https://unsplash.com" target="_blank" rel="noreferrer">
          Unsplash
        </a>
        . Deterministic macro engine in Rust + Next.js 16 frontend.
      </footer>
    </div>
  );
}

function StatusPill({ health }: { health: HealthResponse | null | "loading" }) {
  if (health === "loading") return null;
  if (health === null)
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-tomato-soft px-3 py-1.5 text-xs font-semibold text-tomato" title="Start the Rust backend on port 8080" data-testid="status-pill">
        <WifiOff className="size-3.5" /> Backend offline
      </span>
    );
  const live = health.generator.mode === "live";
  return (
    <span
      data-testid="status-pill"
      title={live ? `${health.generator.provider} · ${health.generator.model}` : health.demo_reason ?? "Demo mode"}
      className={`hidden items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold sm:inline-flex ${live ? "bg-leaf-soft text-leaf-dark" : "bg-carrot-soft text-carrot-dark"}`}
    >
      <span className={`size-2 rounded-full ${live ? "bg-leaf" : "bg-carrot"}`} />
      {live ? `Live · ${health.generator.model}` : "Demo mode"}
    </span>
  );
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function PrefSummary({ prefs }: { prefs: Preferences }) {
  const bits = [
    `${prefs.targets.calories} kcal`,
    `${prefs.targets.protein_g} g protein`,
    `${prefs.max_cook_minutes} min`,
    `${prefs.servings} serving${prefs.servings > 1 ? "s" : ""}`,
    prefs.diet !== "no_preference" ? cap(prefs.diet) : null,
    prefs.cuisine !== "surprise" ? cap(prefs.cuisine) : null,
  ].filter(Boolean);
  return (
    <p className="mt-2 flex flex-wrap gap-1.5">
      {bits.map((b) => (
        <span key={b} className="rounded-full bg-paper px-2.5 py-0.5 text-xs font-medium text-ink-soft ring-1 ring-line">
          {b}
        </span>
      ))}
    </p>
  );
}

function Banner({ tone, message, onDismiss }: { tone: "error" | "warn" | "info"; message: string; onDismiss?: () => void }) {
  const styles = {
    error: "bg-tomato-soft text-tomato border-tomato/20",
    warn: "bg-carrot-soft text-carrot-dark border-carrot/20",
    info: "bg-leaf-soft text-leaf-dark border-leaf/20",
  }[tone];
  return (
    <div role={tone === "error" ? "alert" : "status"} className={`mb-4 flex items-start gap-3 rounded-2xl border px-4 py-3 text-sm font-medium ${styles}`} data-testid={`banner-${tone}`}>
      <AlertTriangle className="mt-0.5 size-4 shrink-0" />
      <p className="flex-1">{message}</p>
      {onDismiss && (
        <button type="button" onClick={onDismiss} aria-label="Dismiss" className="grid size-6 place-items-center rounded-full hover:bg-white/60">
          <X className="size-4" />
        </button>
      )}
    </div>
  );
}

function EmptyMenu({ onBack }: { onBack: () => void }) {
  return (
    <div className="flex flex-col items-center gap-3 py-16 text-center">
      <Goblin className="size-20" mood="think" />
      <p className="font-display text-xl font-semibold">The kitchen is waiting</p>
      <p className="text-sm text-ink-soft">Choose your ingredients and BiteWise will craft your recipes.</p>
      <button type="button" onClick={onBack} className="mt-2 rounded-full bg-leaf px-5 py-2.5 text-sm font-semibold text-white">
        Back to preferences
      </button>
    </div>
  );
}
