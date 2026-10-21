"use client";

import Image from "next/image";
import { AlertTriangle, ChefHat, Heart, RefreshCw, SlidersHorizontal, WifiOff, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { HERO_IMAGE, assignImages } from "@/lib/images";
import { DEFAULT_PREFERENCES, hydratePreferences } from "@/lib/preferences";
import { loadPreferences, loadSaved, removeSaved, saveRecipe, storePreferences, updateSaved } from "@/lib/storage";
import type { FieldError, HealthResponse, Menu, Preferences, Recipe, SavedRecipe } from "@/lib/types";
import Goblin from "./Goblin";
import LoadingKitchen from "./LoadingKitchen";
import PreferencesForm from "./PreferencesForm";
import RecipeCard from "./RecipeCard";
import SavedDrawer from "./SavedDrawer";
import SwapDialog from "./SwapDialog";

type View = "form" | "menu";

export default function MenuGoblinApp() {
  const [prefs, setPrefs] = useState<Preferences>(DEFAULT_PREFERENCES);
  const [hydrated, setHydrated] = useState(false);
  const [view, setView] = useState<View>("form");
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
      try {
        const m = await api.createMenu(prefs, avoid, variation.current);
        setMenu(m);
        setMenuPrefs(prefs);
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
    [prefs, menu],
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
      // Replace only this card; the other two stay exactly as they were.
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

  return (
    <div ref={topRef} className="mx-auto w-full max-w-6xl flex-1 px-4 pb-16 sm:px-6">
      <header className="flex items-center justify-between gap-3 py-5">
        <button type="button" onClick={() => setView("form")} className="flex items-center gap-2" aria-label="MenuGoblin home">
          <Goblin className="size-11" />
          <span className="font-display text-2xl font-bold tracking-tight">
            Menu<span className="text-leaf">Goblin</span>
          </span>
        </button>
        <div className="flex items-center gap-2">
          <StatusPill health={health} />
          <button
            type="button"
            onClick={() => setShowSaved(true)}
            data-testid="open-saved"
            className="inline-flex items-center gap-2 rounded-full border border-line bg-paper px-4 py-2 text-sm font-semibold shadow-sm transition hover:border-carrot"
          >
            <Heart className={`size-4 ${saved.length ? "fill-carrot text-carrot" : ""}`} />
            <span className="hidden sm:inline">Saved</span>
            <span className="rounded-full bg-cream-deep px-2 text-xs tabular-nums" data-testid="saved-count">
              {saved.length}
            </span>
          </button>
        </div>
      </header>

      {view === "form" && (
        <>
          <section className="mb-8 grid items-center gap-8 pt-2 md:grid-cols-[1.15fr_1fr] md:pt-6">
            <div>
              <p className="mb-3 inline-flex items-center gap-2 rounded-full bg-leaf-soft px-3 py-1 text-xs font-semibold uppercase tracking-wider text-leaf-dark">
                <ChefHat className="size-3.5" /> Home-cooking companion
              </p>
              <h1 className="font-display text-5xl font-semibold leading-[0.95] tracking-tight [font-variation-settings:'SOFT'_100] sm:text-6xl lg:text-7xl">
                What&apos;s cooking, <span className="italic text-carrot">human?</span>
              </h1>
              <p className="mt-4 max-w-md text-lg text-ink-soft">Your ingredients. Your goals. A little kitchen magic.</p>
            </div>
            <div className="relative mx-auto aspect-[5/4] w-full max-w-md">
              <div className="absolute inset-0 rotate-3 rounded-[2rem] bg-carrot-soft" />
              <div className="absolute inset-0 -rotate-2 overflow-hidden rounded-[2rem] border-4 border-paper shadow-[var(--shadow-lift)]">
                <Image src={HERO_IMAGE} alt="A colourful home-cooked spread of eggs, greens and avocado" fill priority sizes="(min-width: 768px) 40vw, 90vw" className="object-cover" />
              </div>
              <div className="absolute -bottom-4 -left-3 rotate-[-6deg] rounded-2xl bg-paper px-4 py-2 font-display text-sm font-semibold shadow-[var(--shadow-card)]">
                3 recipes · real macros 🥗
              </div>
            </div>
          </section>

          {error && <Banner tone="error" message={error} onDismiss={() => setError(null)} />}
          <PreferencesForm prefs={prefs} onChange={setPrefs} onSubmit={() => generate()} submitting={loading} fieldErrors={fieldErrors} />
        </>
      )}

      {view === "menu" && (
        <section aria-labelledby="menu-title" className="pt-2">
          <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h1 id="menu-title" className="font-display text-4xl font-semibold tracking-tight sm:text-5xl">
                Tonight&apos;s menu
              </h1>
              {menuPrefs && <PrefSummary prefs={menuPrefs} />}
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => setView("form")} className="inline-flex items-center gap-2 rounded-full border border-line bg-paper px-5 py-3 text-sm font-semibold transition hover:border-leaf">
                <SlidersHorizontal className="size-4" /> Edit preferences
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={() => generate(menu?.recipes.map((r) => r.name) ?? [])}
                className="inline-flex items-center gap-2 rounded-full bg-carrot px-5 py-3 text-sm font-semibold text-white shadow-[var(--shadow-card)] transition hover:bg-carrot-dark disabled:opacity-50"
              >
                <RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} /> Generate another menu
              </button>
            </div>
          </div>

          {demo && !loading && (
            <Banner
              tone="info"
              message="Demo kitchen: these are deterministic sample recipes adapted to your inputs. No AI model is connected (set OPENAI_API_KEY on the backend for live generation)."
            />
          )}
          {error && menu && <Banner tone="error" message={error} onDismiss={() => setError(null)} />}
          {!loading && menu?.warnings.map((w) => <Banner key={w} tone="warn" message={w} />)}

          {loading ? (
            <LoadingKitchen />
          ) : menu ? (
            <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3" data-testid="menu-grid">
              {menu.recipes.map((r, i) => (
                <div key={r.id} className="flex flex-col gap-2">
                  <RecipeCard
                    recipe={r}
                    index={i}
                    image={images[r.id]}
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
          ) : (
            <EmptyMenu onBack={() => setView("form")} />
          )}
          <p className="mt-8 text-center text-xs text-ink-soft">
            Nutrition values are estimates from ingredient reference data. MenuGoblin offers meal-planning help, not medical or dietary advice.
          </p>
        </section>
      )}

      {swapping && menuPrefs && <SwapDialog recipe={swapping} prefs={menuPrefs} onClose={() => setSwapping(null)} onSwapped={onSwapped} />}
      {showSaved && <SavedDrawer saved={saved} onClose={() => setShowSaved(false)} onRemove={(id) => setSaved((s) => removeSaved(s, id))} />}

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
        . Built with a Rust kitchen and a Next.js dining room.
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
      <p className="font-display text-xl font-semibold">The pot is empty</p>
      <p className="text-sm text-ink-soft">Tell the goblin what you have and it&apos;ll cook up three ideas.</p>
      <button type="button" onClick={onBack} className="mt-2 rounded-full bg-leaf px-5 py-2.5 text-sm font-semibold text-white">
        Back to preferences
      </button>
    </div>
  );
}
