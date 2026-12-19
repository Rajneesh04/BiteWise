"use client";

import { CalendarDays, Download, FileDown, FileUp, Heart, Lock, PanelLeftClose, PanelLeftOpen, RefreshCw, SlidersHorizontal, LoaderCircle, WifiOff } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AccountProvider, useAccount, useMacrosVisible } from "@/lib/account";
import { api, ApiError } from "@/lib/api";
import { track } from "@/lib/track";
import { movedToast, planDate } from "@/lib/format";
import { downloadPlan, parsePlan } from "@/lib/planFile";
import { useTurnstile } from "@/lib/turnstile";
import { batchPrepTips, buildGroceryList, mealsOf } from "@/lib/grocery";
import { GOAL_PRESETS, SLOT_LABEL, cadenceLabel, dayTotals, deviationTone, fmtInt, singleDishTargets } from "@/lib/mealPlan";
import { DEFAULT_PREFERENCES, hydratePreferences } from "@/lib/preferences";
import { DEFAULT_STUDIO, weekFromStored, type SavedSingle, type SavedWeek, type StudioState } from "@/lib/studio";
import {
  claimSavedImport,
  clearSaved,
  loadGroceryChecks,
  loadPreferences,
  loadSaved,
  loadSingle,
  loadStudio,
  loadWeek,
  releaseSavedImport,
  removeSaved,
  saveRecipe,
  storeGroceryChecks,
  storePreferences,
  storeSingle,
  storeStudio,
  storeWeek,
  updateSaved,
  withSaved,
  withUpdated,
  withoutSaved,
} from "@/lib/storage";
import type { DailyTargets, FieldError, HealthResponse, MealSlot, Preferences, Recipe, SavedRecipe, StoredPlan, WeekProgress } from "@/lib/types";
import { AccountHeader, GateDialogs, LockChip } from "./Account";
import { Notice, btnPrimary, btnQuiet, btnSecondary } from "./controls";
import { FeedbackButton } from "./FeedbackButton";
import GroceryChecklist from "./GroceryChecklist";
import InputStudio, { presetPriority } from "./InputStudio";
import { Landing } from "./Landing";
import { LegalFooter } from "./LegalFooter";
import LoadingKitchen from "./LoadingKitchen";
import MealDrawer from "./MealDrawer";
import MyPlans from "./MyPlans";
import { OverflowMenu } from "./OverflowMenu";
import RecipeCard from "./RecipeCard";
import SavedDrawer from "./SavedDrawer";
import SwapDialog from "./SwapDialog";
import { useIsWide } from "./useMedia";
import WeekMatrix, { DAY_LOCK_LABEL, mealKey } from "./WeekMatrix";
import { todayIndex } from "./weekShared";

/** Health re-checks while a sleeping backend wakes: 24 × 5 s ≈ 2 minutes. */
const HEALTH_RETRIES = 24;
const HEALTH_RETRY_MS = 5_000;

type Drawer = { kind: "week"; day: number; slot: MealSlot } | { kind: "single"; id: string } | null;
type IngredientSwap = { recipe: Recipe; prefs: Preferences; ingredient?: string; apply: (r: Recipe) => void } | null;

export default function MenuGoblinApp() {
  return (
    <AccountProvider>
      <Studio />
    </AccountProvider>
  );
}

const sameDaily = (a: DailyTargets, b: DailyTargets) => a.calories === b.calories && a.protein_g === b.protein_g && a.carbs_g === b.carbs_g && a.fat_g === b.fat_g;

/** Drop meal slots beyond the tier's limit, the snack first. */
function capSlots(slots: MealSlot[], max: number): MealSlot[] {
  const out = [...slots];
  while (out.length > max) out.splice(out.includes("snack") ? out.indexOf("snack") : out.length - 1, 1);
  return out;
}

function Studio() {
  const { me, ready: accountReady, can, gate, handleGateError, openSignIn, refresh: refreshMe } = useAccount();
  const [prefs, setPrefs] = useState<Preferences>(DEFAULT_PREFERENCES);
  const [studio, setStudio] = useState<StudioState>(DEFAULT_STUDIO);
  const [hydrated, setHydrated] = useState(false);
  const [week, setWeek] = useState<SavedWeek | null>(null);
  const [single, setSingle] = useState<SavedSingle | null>(null);
  const [tab, setTab] = useState<"matrix" | "grocery">("matrix");
  const [railOpen, setRailOpen] = useState(true);
  /** Phones: the visitor left the landing screen for the setup. */
  const [started, setStarted] = useState(false);
  const wide = useIsWide();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldError[]>([]);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [cellErrors, setCellErrors] = useState<Record<string, string>>({});
  const [drawer, setDrawer] = useState<Drawer>(null);
  const [ingSwap, setIngSwap] = useState<IngredientSwap>(null);
  const [saved, setSaved] = useState<SavedRecipe[]>([]);
  /** Where `saved` lives: this browser (guests) or the member's account (docs/freemium.md §9). */
  const [savedSource, setSavedSource] = useState<"local" | "account">("local");
  const [savedLoading, setSavedLoading] = useState(false);
  const [showSaved, setShowSaved] = useState(false);
  const [showPlans, setShowPlans] = useState(false);
  const [checks, setChecks] = useState<Set<string>>(new Set());
  const [pdfBusy, setPdfBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [health, setHealth] = useState<HealthResponse | null | "loading">("loading");
  const [waking, setWaking] = useState(false);
  const [progress, setProgress] = useState<WeekProgress | null>(null);
  const [siteKey, setSiteKey] = useState<string | null>(null);
  const { containerRef: turnstileRef, getToken: getTurnstileToken } = useTurnstile(siteKey);
  const abortRef = useRef<AbortController | null>(null);
  const variation = useRef(0);
  const canvasRef = useRef<HTMLElement>(null);

  // Browser-only state is restored after mount so server and client HTML match.
  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect -- one-time restore from localStorage after mount */
    setPrefs(hydratePreferences(loadPreferences()));
    setStudio(loadStudio());
    const w = loadWeek();
    setWeek(w);
    if (w) {
      setChecks(new Set(loadGroceryChecks(w.plan.id)));
      setRailOpen(false);
    }
    setSingle(loadSingle());
    // The browser list until /api/me says who this is (members then switch to the account's list).
    setSaved(loadSaved());
    setHydrated(true);
    // Seed so a fresh visit doesn't always start from the same suggestions.
    variation.current = Date.now() % 997;
    /* eslint-enable react-hooks/set-state-in-effect */
    api.clientConfig().then((c) => setSiteKey(c.turnstileSiteKey));
  }, []);

  // After /api/me has answered (it sets the guest cookie), so later calls share one guest id.
  // A free-tier backend sleeps when idle and takes up to a minute to wake, so an unreachable
  // backend is retried for a while ("Waking up") before the visitor sees "Offline".
  useEffect(() => {
    if (!accountReady) return;
    track("page_view");
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    const check = async () => {
      const h = await api.health();
      if (cancelled) return;
      if (h || attempt >= HEALTH_RETRIES) {
        setWaking(false);
        setHealth(h);
        // /api/me may have failed while the backend slept: load the account now that it answers.
        if (h && attempt > 0) void refreshMe();
        return;
      }
      attempt += 1;
      setWaking(true);
      timer = setTimeout(check, HEALTH_RETRY_MS);
    };
    void check();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [accountReady, refreshMe]);

  const weekRef = useRef(week);
  const prefsRef = useRef(prefs);
  const studioRef = useRef(studio);
  useEffect(() => {
    weekRef.current = week;
    prefsRef.current = prefs;
    studioRef.current = studio;
  }, [week, prefs, studio]);

  /** Show a server week in place of the local one (same plan: newer view; other plan: replace). */
  const adoptStored = useCallback((stored: StoredPlan, replace: boolean) => {
    const local = weekRef.current;
    if (local && local.plan.id === stored.plan.id) {
      setWeek({ ...local, plan: stored.plan });
      return;
    }
    if (local && !replace) return;
    const next = weekFromStored(stored, studioRef.current);
    if (!next) return;
    setWeek(next);
    setChecks(new Set(loadGroceryChecks(next.plan.id)));
    setCellErrors({});
    setRailOpen(false);
  }, []);

  // Signed in (on load or just now): the server copy of the week wins, so macros appear for a week
  // planned as a guest, and a week planned on another device shows up here.
  const userKey = me ? (me.user ? `u:${me.user.email}` : "guest") : null;
  const syncedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!hydrated || !userKey || syncedFor.current === userKey) return;
    syncedFor.current = userKey;
    if (userKey === "guest") return;
    let cancelled = false;
    void (async () => {
      try {
        const local = weekRef.current;
        const same = local ? await api.getPlan(local.plan.id) : null;
        if (cancelled) return;
        if (same) adoptStored(same, false);
        const latest = await api.getLatestPlan();
        if (cancelled || !latest) return;
        // The account's latest week replaces the local one only when it changed after the local copy
        // was made or opened here (`savedAt`): a week planned on another device shows up, while an
        // older week opened from My plans stays open across reloads.
        const current = weekRef.current;
        const serverTime = Date.parse(latest.updated_at ?? latest.created_at ?? "");
        const newer = !current || (Number.isFinite(serverTime) && serverTime > Date.parse(current.savedAt));
        adoptStored(latest, newer);
      } catch {
        /* keep the local week */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [hydrated, userKey, adoptStored]);

  // Saved dishes follow the identity: guests use this browser's list; members use the account's,
  // after moving any dishes saved here as a guest into it (once: see claimSavedImport).
  const savedFor = useRef<string | null>(null);
  const importingFor = useRef<string | null>(null);
  useEffect(() => {
    if (!hydrated || !userKey || savedFor.current === userKey) return;
    savedFor.current = userKey;
    const still = () => savedFor.current === userKey;
    /* eslint-disable react-hooks/set-state-in-effect -- switching the list's source when the identity changes */
    if (userKey === "guest") {
      setSavedSource("local");
      setSaved(loadSaved());
      setSavedLoading(false);
      return;
    }
    setSavedSource("account");
    setSaved([]);
    setSavedLoading(true);
    /* eslint-enable react-hooks/set-state-in-effect */
    void (async () => {
      let moved = 0;
      const local = loadSaved();
      if (local.length && importingFor.current !== userKey && claimSavedImport(userKey)) {
        importingFor.current = userKey;
        try {
          const r = await api.importSaved(local.map((s) => s.recipe));
          clearSaved();
          moved = r.imported;
        } catch {
          if (still()) setToast("Your saved dishes couldn't be moved to your account yet. They're still in this browser.");
        } finally {
          releaseSavedImport();
          importingFor.current = null;
        }
      }
      try {
        const items = await api.getSaved();
        if (still()) setSaved(items);
      } catch (e) {
        if (still() && !handleGateError(e)) setToast("Your saved dishes couldn't be loaded. Try again in a moment.");
      } finally {
        if (still()) setSavedLoading(false);
      }
      if (moved > 0 && still()) setToast(movedToast(moved));
    })();
  }, [hydrated, userKey, handleGateError]);

  // When this tier can't use custom numbers or more slots, bring stored settings within its limits.
  useEffect(() => {
    if (!hydrated || !me) return;
    const f = me.features;
    const p = prefsRef.current;
    const s = studioRef.current;
    if (!f.custom_targets) {
      const preset = GOAL_PRESETS.find((g) => g.value === p.goal && g.daily) ?? GOAL_PRESETS.find((g) => g.value === "balanced")!;
      if (p.goal !== preset.value) setPrefs({ ...p, goal: preset.value });
      if (!sameDaily(s.daily, preset.daily!) || s.priority !== presetPriority(preset.value)) {
        setStudio((x) => ({ ...x, daily: preset.daily!, priority: presetPriority(preset.value) }));
      }
    }
    if (s.mealSlots.length > f.max_slots) setStudio((x) => ({ ...x, mealSlots: capSlots(x.mealSlots, f.max_slots) }));
  }, [hydrated, me]);

  useEffect(() => {
    if (hydrated) storePreferences(prefs);
  }, [prefs, hydrated]);
  useEffect(() => {
    if (hydrated) storeStudio(studio);
  }, [studio, hydrated]);
  useEffect(() => {
    if (hydrated) storeWeek(week);
  }, [week, hydrated]);
  useEffect(() => {
    if (hydrated && single) storeSingle(single);
  }, [single, hydrated]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(t);
  }, [toast]);

  const mode = studio.mode;
  const fail = (e: unknown) => (e instanceof ApiError ? e : new ApiError("Something went wrong. Try again.", 0, "unknown"));
  // Locked inputs are left out of requests (the stored values stay, for after sign-in).
  const allowedPrefs = useCallback((p: Preferences): Preferences => (can("cuisines") ? p : { ...p, cuisine: "surprise", cuisines: [] }), [can]);
  const allowedRequest = useCallback((r?: string) => (can("special_requests") ? r : undefined), [can]);

  const generate = useCallback(
    async (avoid: string[] = []) => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setLoading(true);
      setProgress(null);
      setError(null);
      setFieldErrors([]);
      variation.current += 1;
      // Phones: the week replaces the setup screen, so start at the top; one-meal ideas sit under the inputs.
      const phone = window.matchMedia("(max-width: 1023px)").matches;
      if (phone && studio.mode === "week") window.scrollTo(0, 0);
      else if (phone) canvasRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      try {
        if (studio.mode === "week") {
          let token: string | null = null;
          try {
            token = await getTurnstileToken();
          } catch {
            throw new ApiError("We couldn't confirm you're a person. Please reload the page and try again.", 403, "challenge_failed");
          }
          if (ctrl.signal.aborted) return;
          const plan = await api.createWeek(
            {
              preferences: allowedPrefs(prefs),
              daily: studio.daily,
              priority: studio.priority,
              mealSlots: studio.mealSlots,
              variation: variation.current,
              avoidRecipeNames: avoid,
              request: allowedRequest(studio.request),
            },
            { signal: ctrl.signal, onProgress: setProgress, turnstileToken: token },
          );
          setWeek({ plan, prefs, studio, savedAt: new Date().toISOString() });
          setChecks(new Set());
          setCellErrors({});
          setTab("matrix");
          setRailOpen(false);
          if (phone) window.scrollTo(0, 0);
        } else {
          const targets = singleDishTargets(studio.daily, studio.mealSlots, studio.singleSlot, studio.priority);
          const p = { ...allowedPrefs(prefs), targets };
          const menu = await api.createMenu(p, avoid, variation.current, 3, studio.singleSlot, ctrl.signal, allowedRequest(studio.request));
          setSingle({ menu, prefs: p, slot: studio.singleSlot });
          setCellErrors({});
        }
        void refreshMe();
      } catch (e) {
        if ((e as Error)?.name === "AbortError") return;
        if (handleGateError(e)) return;
        const err = fail(e);
        setError(err.message);
        setFieldErrors(err.fields);
        if (err.fields.length) setRailOpen(true);
      } finally {
        if (abortRef.current === ctrl) {
          abortRef.current = null;
          setLoading(false);
          setProgress(null);
        }
      }
    },
    [prefs, studio, getTurnstileToken, allowedPrefs, allowedRequest, refreshMe, handleGateError],
  );

  const cancel = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setLoading(false);
    setProgress(null);
    setToast("Stopped. Your inputs are still here.");
  };

  const markBusy = (key: string, on: boolean) =>
    setBusy((s) => {
      const n = new Set(s);
      if (on) n.add(key);
      else n.delete(key);
      return n;
    });

  const setCellError = (key: string, msg: string | null) =>
    setCellErrors((c) => {
      const next = { ...c };
      if (msg) next[key] = msg;
      else delete next[key];
      return next;
    });

  // ----- week actions -----

  const swapWeekDish = async (dayIndex: number, slot: MealSlot, request?: string) => {
    if (!week) return;
    const key = mealKey(dayIndex, slot);
    const day = week.plan.days[dayIndex];
    markBusy(key, true);
    setCellError(key, null);
    variation.current += 1;
    try {
      const meal = await api.swapWeekMeal({
        planId: week.plan.id,
        day: day.index,
        slot,
        avoidRecipeNames: mealsOf(week.plan).map((m) => m.recipe.name),
        variation: variation.current,
        request: allowedRequest(request),
      });
      // Replace only this meal; the rest of the week stays exactly as it was.
      setWeek((w) =>
        w && {
          ...w,
          plan: {
            ...w.plan,
            days: w.plan.days.map((d) => (d.index !== dayIndex ? d : { ...d, meals: d.meals.map((m) => (m.slot === slot ? meal : m)) })),
          },
        },
      );
      setToast(`${day.name} ${SLOT_LABEL[slot].toLowerCase()}: ${meal.recipe.name}`);
      void refreshMe();
    } catch (e) {
      if (handleGateError(e)) return;
      const err = fail(e);
      setCellError(
        key,
        err.code === "not_found" ? "This week isn't saved in your MenuGoblin account, so its dishes can't be swapped. Plan a new week to swap dishes." : err.message,
      );
    } finally {
      markBusy(key, false);
    }
  };

  const replaceWeekRecipe = (dayIndex: number, slot: MealSlot, recipe: Recipe) =>
    setWeek((w) =>
      w && {
        ...w,
        plan: {
          ...w.plan,
          days: w.plan.days.map((d) => (d.index !== dayIndex ? d : { ...d, meals: d.meals.map((m) => (m.slot === slot ? { ...m, recipe } : m)) })),
        },
      },
    );

  const toggleCheck = (id: string) => {
    if (!week) return;
    setChecks((c) => {
      const n = new Set(c);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      storeGroceryChecks(week.plan.id, [...n]);
      return n;
    });
  };

  const downloadPdf = async () => {
    if (!week || !gate("pdf")) return;
    setPdfBusy(true);
    try {
      const { downloadWeekPdf } = await import("@/lib/pdf/download");
      await downloadWeekPdf({ plan: week.plan, servings: week.prefs.servings, onHand: week.prefs.ingredients, generatedAt: new Date() });
      track("pdf_download");
      setToast("PDF downloaded");
    } catch (e) {
      console.error(e);
      setError("The PDF couldn't be created. Try again, or use a current version of Chrome, Edge, Firefox or Safari.");
    } finally {
      setPdfBusy(false);
    }
  };

  const exportPlan = () => {
    if (!week || !gate("export")) return;
    downloadPlan(week);
    track("export_plan");
    setToast("Plan exported as a JSON file");
  };

  const importPlan = async (file: File) => {
    if (!gate("import")) return;
    const result = parsePlan(await file.text());
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setError(null);
    setWeek(result.week);
    setChecks(new Set(loadGroceryChecks(result.week.plan.id)));
    setCellErrors({});
    setTab("matrix");
    setStudio((s) => ({ ...s, mode: "week" }));
    setRailOpen(false);
    track("import_plan");
    setToast("Plan imported");
  };

  const changeTab = (t: "matrix" | "grocery") => {
    setTab(t);
    track("tab_view", { tab: t });
    if (t === "grocery") track("grocery_open");
  };

  // ----- single-dish actions -----

  const regenerateSingle = async (recipe: Recipe, request?: string) => {
    if (!single) return;
    markBusy(recipe.id, true);
    setCellError(recipe.id, null);
    variation.current += 1;
    try {
      const fresh = await api.regenerate(recipe.id, allowedPrefs(single.prefs), single.menu.recipes.map((r) => r.name), variation.current, single.slot, allowedRequest(request));
      setSingle((s) => s && { ...s, menu: { ...s.menu, recipes: s.menu.recipes.map((r) => (r.id === recipe.id ? fresh : r)) } });
      setToast(`Replaced with ${fresh.name}`);
      void refreshMe();
    } catch (e) {
      if (handleGateError(e)) return;
      setCellError(recipe.id, fail(e).message);
    } finally {
      markBusy(recipe.id, false);
    }
  };

  // Members: optimistic edits to the account list, undone when the server refuses.
  const unsave = (id: string) => {
    if (savedSource === "local") {
      setSaved((s) => removeSaved(s, id));
      setToast("Removed from saved recipes");
      return;
    }
    const index = saved.findIndex((s) => s.recipe.id === id);
    if (index < 0) return;
    const entry = saved[index];
    setSaved((s) => withoutSaved(s, id));
    setToast("Removed from saved recipes");
    api.unsaveRemote(id).catch((e) => {
      setSaved((s) => (s.some((x) => x.recipe.id === id) ? s : [...s.slice(0, index), entry, ...s.slice(index)]));
      if (!handleGateError(e)) setToast(`${entry.recipe.name} couldn't be removed. Try again.`);
    });
  };

  const save = (recipe: Recipe) => {
    if (savedSource === "local") {
      setSaved((s) => saveRecipe(s, recipe));
      setToast(`Saved ${recipe.name}`);
      return;
    }
    setSaved((s) => withSaved(s, recipe));
    setToast(`Saved ${recipe.name}`);
    api
      .saveRemote(recipe)
      .then((stored) => setSaved((s) => s.map((x) => (x.recipe.id === recipe.id ? stored : x))))
      .catch((e) => {
        setSaved((s) => withoutSaved(s, recipe.id));
        if (handleGateError(e)) return;
        const err = fail(e);
        setToast(err.code === "invalid_input" ? err.message : `${recipe.name} couldn't be saved. Try again.`);
      });
  };

  const toggleSave = (recipe: Recipe) => (saved.some((s) => s.recipe.id === recipe.id) ? unsave(recipe.id) : save(recipe));

  /** A saved dish changed (ingredient swap): keep the saved copy in step. */
  const refreshSaved = (recipe: Recipe) => {
    if (!saved.some((s) => s.recipe.id === recipe.id)) return;
    if (savedSource === "local") {
      setSaved((s) => updateSaved(s, recipe));
      return;
    }
    setSaved((s) => withUpdated(s, recipe));
    api
      .saveRemote(recipe)
      .then((stored) => setSaved((s) => withUpdated(s, stored.recipe)))
      .catch(() => setToast("The saved copy of this dish couldn't be updated. Try again."));
  };

  const openSaved = () => {
    setShowSaved(true);
    track("saved_open", { source: savedSource, count: saved.length });
  };

  // ----- my plans -----

  const openPlans = () => {
    track("plans_open", { signed_in: !!me?.user });
    if (!me?.user) {
      openSignIn("my_plans");
      return;
    }
    setShowPlans(true);
  };

  /** Load a stored week into the week view (and localStorage). Resolves to an error message or null. */
  const openPlan = async (id: string, newestKnown: string | null): Promise<string | null> => {
    try {
      const stored = await api.getPlan(id);
      if (!stored) return "This week is no longer in your account.";
      // Opened now: the latest week only replaces it on reload when that week changes later.
      const known = newestKnown ? Date.parse(newestKnown) : NaN;
      const savedAt = new Date(Number.isFinite(known) ? Math.max(Date.now(), known) : Date.now()).toISOString();
      const next = weekFromStored(stored, studioRef.current, savedAt);
      if (!next) return "This week couldn't be opened.";
      abortRef.current?.abort();
      abortRef.current = null;
      setLoading(false);
      setError(null);
      setWeek(next);
      setChecks(new Set(loadGroceryChecks(next.plan.id)));
      setCellErrors({});
      setTab("matrix");
      setStudio((s) => ({ ...s, mode: "week" }));
      setRailOpen(false);
      setShowPlans(false);
      track("plan_reopen");
      const when = planDate(stored.created_at ?? "");
      setToast(when ? `Opened your week from ${when}` : "Opened your week");
      return null;
    } catch (e) {
      if (handleGateError(e)) {
        setShowPlans(false);
        return null;
      }
      return fail(e).message;
    }
  };

  const planDeleted = (id: string) => {
    track("plan_delete", { open: weekRef.current?.plan.id === id });
    if (weekRef.current?.plan.id === id) {
      setWeek(null);
      setChecks(new Set());
      setCellErrors({});
    }
    setToast("Week deleted");
  };

  // ----- derived -----

  const grocery = useMemo(() => (week ? buildGroceryList(mealsOf(week.plan), week.prefs.ingredients) : null), [week]);
  const tips = useMemo(() => (grocery ? batchPrepTips(grocery) : []), [grocery]);
  const demo = health !== "loading" && health !== null && health.demo;

  const drawerData = (() => {
    if (!drawer) return null;
    if (drawer.kind === "week" && week) {
      const day = week.plan.days[drawer.day];
      const meal = day?.meals.find((m) => m.slot === drawer.slot);
      return meal
        ? { context: `${day.name} · ${SLOT_LABEL[meal.slot]}`, recipe: meal.recipe, targets: meal.targets, locked: week.plan.locked, prefs: { ...week.prefs, targets: meal.targets } }
        : null;
    }
    if (drawer.kind === "single" && single) {
      const r = single.menu.recipes.find((x) => x.id === drawer.id);
      return r ? { context: `${SLOT_LABEL[single.slot]} idea`, recipe: r, targets: single.prefs.targets, locked: single.menu.locked, prefs: single.prefs } : null;
    }
    return null;
  })();

  // Phones (below lg) show one screen at a time: the landing, the setup, or the result.
  const hasResult = mode === "week" ? !!week : !!single;
  const phoneView: "landing" | "setup" | "content" | "stacked" = loading
    ? "content"
    : hasResult
      ? mode === "week"
        ? railOpen
          ? "setup"
          : "content"
        : "stacked"
      : started || week
        ? "setup"
        : "landing";
  const startSetup = () => {
    setStarted(true);
    window.scrollTo(0, 0);
  };
  const leaveSetup = () => {
    if (week) {
      setStudio((s) => ({ ...s, mode: "week" }));
      setRailOpen(false);
    } else setStarted(false);
    window.scrollTo(0, 0);
  };
  const editInputs = () => {
    setRailOpen(true);
    if (!wide) window.scrollTo(0, 0);
  };
  const notices = (
    <>
      {error && (
        <div className="mb-4">
          <Notice tone="error" onDismiss={() => setError(null)}>
            {error}
          </Notice>
        </div>
      )}
      {demo && !loading && (
        <div className={`mb-4 ${phoneView === "landing" ? "max-lg:hidden" : ""}`}>
          <Notice tone="info">Sample dishes: the full kitchen is offline right now.</Notice>
        </div>
      )}
    </>
  );
  // In the phone setup the result column is hidden, so its messages move above the inputs.
  const noticesInRail = !wide && phoneView === "setup";

  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-line bg-canvas px-4 sm:px-6">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setRailOpen((o) => !o)}
            aria-pressed={railOpen}
            aria-controls="studio-rail"
            className="hidden size-8 place-items-center rounded-md text-stone hover:bg-line/60 hover:text-ink lg:grid"
            title={railOpen ? "Hide inputs" : "Show inputs"}
            data-testid="toggle-rail"
          >
            {railOpen ? <PanelLeftClose className="size-4" /> : <PanelLeftOpen className="size-4" />}
            <span className="sr-only">{railOpen ? "Hide inputs" : "Show inputs"}</span>
          </button>
          <span className="display text-[1.7rem] leading-none text-ink">MenuGoblin</span>
        </div>
        <div className="flex items-center gap-2">
          <OfflinePill health={health} waking={waking} />
          {me && !me.user && (
            <button type="button" onClick={openPlans} data-testid="open-plans-guest" className={btnQuiet} title="My plans">
              <CalendarDays className="size-4" aria-hidden />
              <span className="sr-only sm:not-sr-only">My plans</span>
            </button>
          )}
          <button type="button" onClick={openSaved} data-testid="open-saved" className={btnQuiet} data-source={savedSource}>
            <Heart className={`size-4 ${saved.length ? "fill-terracotta text-terracotta" : ""}`} />
            <span className="hidden sm:inline">Saved</span>
            <span className="num text-[12px]" data-testid="saved-count">
              {saved.length}
            </span>
          </button>
          <AccountHeader onMyPlans={openPlans} />
        </div>
      </header>

      <div className="flex-1 lg:flex">
        <aside
          id="studio-rail"
          aria-label="Inputs"
          className={`border-b border-line bg-canvas lg:sticky lg:top-14 lg:h-[calc(100vh-3.5rem)] lg:w-[25rem] lg:shrink-0 lg:overflow-y-auto lg:border-b-0 lg:border-r scroll-quiet ${
            railOpen ? "" : "lg:hidden"
          } ${phoneView === "setup" || phoneView === "stacked" ? "" : "max-lg:hidden"}`}
        >
          {noticesInRail && <div className="px-4 pt-4">{notices}</div>}
          <InputStudio prefs={prefs} onPrefs={setPrefs} studio={studio} onStudio={setStudio} onSubmit={() => generate()} submitting={loading} fieldErrors={fieldErrors} onBack={phoneView === "setup" ? leaveSetup : undefined} backLabel={week ? "Back to your week" : "Back"} />
        </aside>

        <main
          ref={canvasRef}
          className={`min-w-0 flex-1 scroll-mt-14 px-4 pb-16 pt-4 sm:px-8 lg:pt-6 ${phoneView === "setup" ? "max-lg:hidden" : ""}`}
          aria-live="polite"
        >
          {!noticesInRail && notices}

          {loading ? (
            <LoadingKitchen mode={mode} rows={mode === "week" ? studio.mealSlots.length : 1} progress={progress} onCancel={cancel} />
          ) : mode === "week" ? (
            week ? (
              <WeekCanvas
                week={week}
                tab={tab}
                onTab={changeTab}
                busy={busy}
                errors={cellErrors}
                grocery={grocery}
                tips={tips}
                checks={checks}
                onToggleCheck={toggleCheck}
                onResetChecks={() => {
                  setChecks(new Set());
                  storeGroceryChecks(week.plan.id, []);
                }}
                onOpen={(day, slot) => setDrawer({ kind: "week", day, slot })}
                onSwap={swapWeekDish}
                onNewWeek={() => generate(mealsOf(week.plan).map((m) => m.recipe.name))}
                onPdf={downloadPdf}
                pdfBusy={pdfBusy}
                onExport={exportPlan}
                onImport={importPlan}
                onEditInputs={editInputs}
                onMyPlans={me?.user ? openPlans : undefined}
                wide={wide}
              />
            ) : (
              <>
                {phoneView === "landing" && (
                  <div className="-mx-4 -mt-4 sm:-mx-8 lg:hidden">
                    <Landing onStart={startSetup} />
                  </div>
                )}
                <div className={phoneView === "landing" ? "max-lg:hidden" : ""}>
                  <EmptyWeek slots={studio.mealSlots} onImport={importPlan} importLocked={!can("import")} onLocked={() => gate("import")} />
                </div>
              </>
            )
          ) : single ? (
            <section aria-labelledby="single-title">
              <div className="mb-6 flex flex-wrap items-end justify-between gap-3 border-b border-line pb-4">
                <div>
                  <h1 id="single-title" className="display text-[2.6rem] sm:text-[3.2rem]">
                    {SLOT_LABEL[single.slot]} ideas
                  </h1>
                  <p className="num mt-1 text-[12px] text-stone">
                    Target per serving: {fmtInt(single.prefs.targets.calories)} kcal, {Math.round(single.prefs.targets.protein_g)} g protein
                  </p>
                </div>
                <button type="button" onClick={() => generate(single.menu.recipes.map((r) => r.name))} className={btnSecondary}>
                  <RefreshCw className="size-4" /> Three new ideas
                </button>
              </div>
              {single.menu.warnings.map((w) => (
                <div key={w} className="mb-3">
                  <Notice tone="warn">{w}</Notice>
                </div>
              ))}
              <div className="grid items-start gap-5 md:grid-cols-2 xl:grid-cols-3" data-testid="menu-grid">
                {single.menu.recipes.map((r) => (
                  <div key={r.id}>
                    <RecipeCard
                      recipe={r}
                      targets={single.prefs.targets}
                      locked={single.menu.locked}
                      saved={saved.some((s) => s.recipe.id === r.id)}
                      busy={busy.has(r.id)}
                      onOpen={() => setDrawer({ kind: "single", id: r.id })}
                      onToggleSave={() => toggleSave(r)}
                      onRegenerate={() => regenerateSingle(r)}
                    />
                    {cellErrors[r.id] && (
                      <p className="mt-2 text-[12px] text-brick" role="alert">
                        {cellErrors[r.id]}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </section>
          ) : (
            <>
              {phoneView === "landing" && (
                <div className="-mx-4 -mt-4 sm:-mx-8 lg:hidden">
                  <Landing onStart={startSetup} />
                </div>
              )}
              <div className={phoneView === "landing" ? "max-lg:hidden" : ""}>
                <EmptySingle slot={studio.singleSlot} />
              </div>
            </>
          )}

          <div ref={turnstileRef} className="mt-4 empty:hidden" data-testid="turnstile" />

          <p className="mt-12 max-w-2xl text-[12px] leading-relaxed text-stone">
            Nutrition values are calculated from ingredient weights and reference tables and are estimates. MenuGoblin offers meal-planning help, not medical or dietetic advice.
          </p>
          <div className="-mx-4 mt-6 sm:-mx-8">
            <LegalFooter />
            <FeedbackButton email={me?.user?.email ?? null} planId={week?.plan.id ?? null} />
          </div>
        </main>
      </div>

      {drawerData && (
        <MealDrawer
          context={drawerData.context}
          recipe={drawerData.recipe}
          targets={drawerData.targets}
          locked={drawerData.locked}
          saved={saved.some((s) => s.recipe.id === drawerData.recipe.id)}
          swapBusy={drawer?.kind === "week" ? busy.has(mealKey(drawer.day, drawer.slot)) : busy.has(drawerData.recipe.id)}
          onToggleSave={() => toggleSave(drawerData.recipe)}
          swapError={drawer?.kind === "week" ? cellErrors[mealKey(drawer.day, drawer.slot)] : cellErrors[drawerData.recipe.id]}
          onSwapDish={(request) => {
            if (drawer?.kind === "week") void swapWeekDish(drawer.day, drawer.slot, request);
            else void regenerateSingle(drawerData.recipe, request).then(() => setDrawer(null));
          }}
          onSwapIngredient={(ingredient) => {
            const d = drawer;
            setIngSwap({
              recipe: drawerData.recipe,
              prefs: drawerData.prefs,
              ingredient,
              apply: (r) => {
                if (d?.kind === "week") replaceWeekRecipe(d.day, d.slot, r);
                else setSingle((s) => s && { ...s, menu: { ...s.menu, recipes: s.menu.recipes.map((x) => (x.id === r.id ? r : x)) } });
                refreshSaved(r);
              },
            });
          }}
          onClose={() => setDrawer(null)}
        />
      )}

      {ingSwap && (
        <SwapDialog
          recipe={ingSwap.recipe}
          prefs={ingSwap.prefs}
          ingredient={ingSwap.ingredient}
          onClose={() => setIngSwap(null)}
          onSwapped={(updated, from, to) => {
            ingSwap.apply(updated);
            setIngSwap(null);
            setToast(`Swapped ${from} for ${to}. Nutrition recalculated.`);
          }}
        />
      )}

      {showSaved && <SavedDrawer saved={saved} source={savedSource} loading={savedLoading} onClose={() => setShowSaved(false)} onRemove={unsave} />}

      {showPlans && <MyPlans currentPlanId={week?.plan.id ?? null} onOpen={openPlan} onDeleted={planDeleted} onClose={() => setShowPlans(false)} />}

      <GateDialogs />

      {toast && (
        <div
          role="status"
          className="fixed bottom-[calc(5.5rem+env(safe-area-inset-bottom))] left-1/2 z-[70] w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-md bg-ink px-4 py-2.5 text-center text-[13px] font-medium text-canvas motion-safe:animate-fade lg:bottom-6"
        >
          {toast}
        </div>
      )}
    </div>
  );
}

function WeekCanvas({
  week,
  tab,
  onTab,
  busy,
  errors,
  grocery,
  tips,
  checks,
  onToggleCheck,
  onResetChecks,
  onOpen,
  onSwap,
  onNewWeek,
  onPdf,
  pdfBusy,
  onEditInputs,
  onExport,
  onImport,
  onMyPlans,
  wide,
}: {
  week: SavedWeek;
  tab: "matrix" | "grocery";
  onTab: (t: "matrix" | "grocery") => void;
  busy: Set<string>;
  errors: Record<string, string>;
  grocery: ReturnType<typeof buildGroceryList> | null;
  tips: string[];
  checks: Set<string>;
  onToggleCheck: (id: string) => void;
  onResetChecks: () => void;
  onOpen: (day: number, slot: MealSlot) => void;
  onSwap: (day: number, slot: MealSlot) => void;
  onNewWeek: () => void;
  onPdf: () => void;
  pdfBusy: boolean;
  onEditInputs: () => void;
  onExport: () => void;
  onImport: (file: File) => void;
  /** Members: open My plans (also in the phone toolbar's menu). */
  onMyPlans?: () => void;
  /** At the `lg` breakpoint and up: the desktop header and matrix. */
  wide: boolean;
}) {
  const { plan, prefs } = week;
  const { can, gate } = useAccount();
  const t = plan.daily_targets;
  const macros = useMacrosVisible(plan.locked);
  const all = plan.days.map(dayTotals);
  const totals = macros && all.every((x) => x !== null) ? (all as NonNullable<(typeof all)[number]>[]) : null;
  const avg = (k: "calories" | "protein_g" | "carbs_g" | "fat_g") => (totals ? totals.reduce((a, x) => a + x[k], 0) / Math.max(1, totals.length) : 0);
  const onTarget = totals ? totals.filter((x) => deviationTone(x.calories, t.calories) === "ok").length : 0;
  const pdfLocked = !can("pdf");
  const exportLocked = !can("export");
  const importLocked = !can("import");
  const people = `${prefs.servings} ${prefs.servings === 1 ? "person" : "people"}`;

  // Phones show one day at a time: today's, when the plan covers it. A different week starts there again.
  const [day, setDay] = useState(() => todayIndex(plan.days));
  const [dayFor, setDayFor] = useState(plan.id);
  if (dayFor !== plan.id) {
    setDayFor(plan.id);
    setDay(todayIndex(plan.days));
  }
  const importRef = useRef<HTMLInputElement>(null);

  const pdfButton = (
    <button
      type="button"
      onClick={onPdf}
      disabled={pdfBusy}
      className={wide ? btnPrimary : "inline-flex h-11 items-center gap-1.5 rounded-[10px] bg-terracotta-deep px-3.5 text-[13px] font-semibold text-white transition-colors hover:bg-[#9a3f1f] disabled:opacity-45"}
      data-testid="download-pdf"
      data-locked={pdfLocked ? "true" : undefined}
      title={pdfLocked ? "Sign in to download the PDF" : undefined}
    >
      {pdfLocked ? <Lock className="size-4" aria-hidden /> : <Download className="size-4" aria-hidden />} {pdfBusy ? (wide ? "Preparing PDF…" : "PDF…") : wide ? "Download A4 PDF" : "PDF"}
      {pdfLocked && <span className="sr-only">, sign in required</span>}
    </button>
  );

  return (
    <section aria-labelledby="week-title">
      {wide ? (
        <>
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 id="week-title" className="display text-[2.6rem] sm:text-[3.4rem]">
                Monday to Sunday
              </h1>
              <p className="mt-1.5 text-[13px] text-stone">
                {cadenceLabel(plan.meal_slots)} for {people}.{" "}
                <button type="button" onClick={onEditInputs} data-testid="edit-inputs" className="font-medium text-ink underline decoration-line-strong underline-offset-2 hover:decoration-ink">
                  Edit inputs
                </button>
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <ImportPlanButton onImport={onImport} locked={importLocked} onLocked={() => gate("import")} />
              <button
                type="button"
                onClick={onExport}
                className={btnQuiet}
                data-testid="export-plan"
                data-locked={exportLocked ? "true" : undefined}
                title={exportLocked ? "Sign in to export plans" : "Save this plan as a file you can import later or on another device"}
              >
                {exportLocked ? <Lock className="size-4" aria-hidden /> : <FileDown className="size-4" />} Export
                {exportLocked && <span className="sr-only">, sign in required</span>}
              </button>
              <button type="button" onClick={onNewWeek} className={btnSecondary} data-testid="new-week">
                <RefreshCw className="size-4" /> New week
              </button>
              {pdfButton}
            </div>
          </div>

          {!totals ? (
            <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-line bg-surface px-3.5 py-2.5" data-testid="week-summary-locked">
              <p className="num text-[12px] text-stone">
                Daily target: <span className="text-ink">{fmtInt(t.calories)} kcal</span> · <span className="text-sage">{Math.round(t.protein_g)} g protein</span> ·{" "}
                <span className="text-ochre-ink">{Math.round(t.carbs_g ?? 0)} g carbs</span> · <span className="text-slate">{Math.round(t.fat_g ?? 0)} g fat</span>
              </p>
              <LockChip label={DAY_LOCK_LABEL} testId="lock-week-summary" />
            </div>
          ) : (
            <dl className="mt-5 grid grid-cols-2 gap-px overflow-hidden rounded-md border border-line bg-line sm:grid-cols-5" data-testid="week-summary">
              {(
                [
                  ["Daily average", `${fmtInt(avg("calories"))} kcal`, `target ${fmtInt(t.calories)}`, "text-ink"],
                  ["Protein", `${Math.round(avg("protein_g"))} g`, `target ${Math.round(t.protein_g)} g`, "text-sage"],
                  ["Carbs", `${Math.round(avg("carbs_g"))} g`, `target ${Math.round(t.carbs_g ?? 0)} g`, "text-ochre-ink"],
                  ["Fat", `${Math.round(avg("fat_g"))} g`, `target ${Math.round(t.fat_g ?? 0)} g`, "text-slate"],
                  ["Days within 10%", `${onTarget} of ${plan.days.length}`, "calories", "text-ink"],
                ] as const
              ).map(([label, value, sub, tone]) => (
                <div key={label} className="bg-surface px-3.5 py-2.5 last:col-span-2 sm:last:col-span-1">
                  <dt className="text-[12px] text-stone">{label}</dt>
                  <dd className={`num mt-0.5 text-[1.05rem] font-semibold ${tone}`}>{value}</dd>
                  <dd className="num text-[11px] text-stone">{sub}</dd>
                </div>
              ))}
            </dl>
          )}
        </>
      ) : (
        <>
          <div className="flex items-center justify-between gap-3">
            <h1 id="week-title" className="display min-w-0 text-[1.9rem] leading-[1.05]">
              Your week
            </h1>
            <div className="flex shrink-0 items-center gap-2">
              {pdfButton}
              <OverflowMenu
                actions={[
                  {
                    id: "import",
                    label: "Import a plan",
                    icon: <FileUp className="size-4" />,
                    locked: importLocked,
                    testId: "import-plan",
                    onSelect: () => gate("import") && importRef.current?.click(),
                  },
                  { id: "export", label: "Export plan file", icon: <FileDown className="size-4" />, locked: exportLocked, testId: "export-plan", onSelect: onExport },
                  { id: "new", label: "New week", icon: <RefreshCw className="size-4" />, testId: "new-week", onSelect: onNewWeek },
                  ...(onMyPlans ? [{ id: "plans", label: "My plans", icon: <CalendarDays className="size-4" />, testId: "menu-my-plans", onSelect: onMyPlans }] : []),
                  { id: "edit", label: "Edit inputs", icon: <SlidersHorizontal className="size-4" />, testId: "menu-edit-inputs", onSelect: onEditInputs },
                ]}
              />
              <ImportInput inputRef={importRef} onImport={onImport} />
            </div>
          </div>
          <p className="mt-1 text-[13px] text-stone">
            {plan.meal_slots.length} meals a day · {people} ·{" "}
            <button type="button" onClick={onEditInputs} data-testid="edit-inputs" className="font-medium text-ink underline decoration-line-strong underline-offset-2 hover:decoration-ink">
              Edit inputs
            </button>
          </p>
          {totals ? (
            <p className="mt-1 text-[12px] text-stone" data-testid="week-summary-line">
              Avg <span className="num text-ink">{fmtInt(avg("calories"))}</span> kcal · <span className="num text-ink">{Math.round(avg("protein_g"))}</span> g protein ·{" "}
              <span className="num text-ink">{onTarget}</span> of {plan.days.length} days on target
            </p>
          ) : (
            <p className="mt-1 text-[12px] text-stone" data-testid="week-summary-locked">
              Daily target <span className="num text-ink">{fmtInt(t.calories)}</span> kcal · <span className="num text-ink">{Math.round(t.protein_g)}</span> g protein
            </p>
          )}
        </>
      )}

      {plan.warnings.length > 0 && (
        <div className="mt-4 space-y-2">
          {plan.warnings.map((w) => (
            <Notice key={w} tone="warn">
              {w}
            </Notice>
          ))}
        </div>
      )}

      <div role="tablist" aria-label="Plan views" className="mt-3.5 flex gap-6 border-b border-line lg:mt-7">
        {(
          [
            ["matrix", wide ? "Menu matrix" : "Menu", null],
            ["grocery", wide ? "Grocery checklist" : "Grocery list", grocery?.itemCount ?? 0],
          ] as const
        ).map(([id, label, count]) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`tab-${id}`}
            aria-selected={tab === id}
            aria-controls={`panel-${id}`}
            onClick={() => onTab(id)}
            data-testid={`tab-${id}`}
            className={`-mb-px min-h-11 border-b-2 text-[14px] font-semibold transition-colors lg:min-h-0 lg:pb-2.5 ${tab === id ? "border-terracotta text-ink" : "border-transparent text-stone hover:text-ink"}`}
          >
            {label}
            {count != null && <span className="num ml-1.5 text-[12px] font-normal text-stone">{count}</span>}
          </button>
        ))}
      </div>

      <div className="pt-2 lg:pt-5">
        <div role="tabpanel" id="panel-matrix" aria-labelledby="tab-matrix" hidden={tab !== "matrix"}>
          {tab === "matrix" && <WeekMatrix plan={plan} busy={busy} errors={errors} onOpen={onOpen} onSwap={onSwap} day={day} onDay={setDay} />}
        </div>
        <div role="tabpanel" id="panel-grocery" aria-labelledby="tab-grocery" hidden={tab !== "grocery"}>
          {tab === "grocery" && grocery && (
            <div className="pt-3 lg:pt-0">
              <GroceryChecklist list={grocery} tips={tips} checked={checks} onToggle={onToggleCheck} onReset={onResetChecks} servings={prefs.servings} />
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Hidden file input that reads a plan exported from MenuGoblin. Stays mounted while a menu closes. */
function ImportInput({ inputRef, onImport }: { inputRef: React.RefObject<HTMLInputElement | null>; onImport: (file: File) => void }) {
  return (
    <input
      ref={inputRef}
      type="file"
      accept="application/json,.json"
      className="sr-only"
      tabIndex={-1}
      aria-label="Import a MenuGoblin plan file"
      data-testid="import-plan-input"
      onChange={(e) => {
        const f = e.target.files?.[0];
        e.target.value = "";
        if (f) onImport(f);
      }}
    />
  );
}

/** Hidden file input behind a quiet button. */
function ImportPlanButton({ onImport, locked, onLocked }: { onImport: (file: File) => void; locked: boolean; onLocked: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        onClick={() => (locked ? onLocked() : input.current?.click())}
        className={btnQuiet}
        data-testid="import-plan"
        data-locked={locked ? "true" : undefined}
        title={locked ? "Sign in to import plans" : undefined}
      >
        {locked ? <Lock className="size-4" aria-hidden /> : <FileUp className="size-4" />} Import
        {locked && <span className="sr-only">, sign in required</span>}
      </button>
      <ImportInput inputRef={input} onImport={onImport} />
    </>
  );
}

/** Before the first plan: the empty matrix the plan will fill, plus how to get there. */
function EmptyWeek({ slots, onImport, importLocked, onLocked }: { slots: MealSlot[]; onImport: (file: File) => void; importLocked: boolean; onLocked: () => void }) {
  return (
    <section aria-labelledby="empty-title" data-testid="empty-week">
      <h1 id="empty-title" className="display max-w-3xl text-[2.8rem] sm:text-[4rem]">
        Seven days of meals, sized to your macros.
      </h1>
      <ol className="mt-6 grid max-w-3xl gap-4 text-[14px] leading-relaxed text-stone sm:grid-cols-3">
        <li>
          <span className="num mr-1.5 text-terracotta-deep">1</span>Choose which meals you eat each day. Your daily targets are split across only those.
        </li>
        <li>
          <span className="num mr-1.5 text-terracotta-deep">2</span>List what&apos;s in your pantry and pick a diet and cuisine styles.
        </li>
        <li>
          <span className="num mr-1.5 text-terracotta-deep">3</span>Set daily calories and macros, then plan the week. Every dish can be swapped on its own.
        </li>
      </ol>
      <div className="mt-5 flex items-center gap-2 text-[13px] text-stone">
        Have a plan file from before? <ImportPlanButton onImport={onImport} locked={importLocked} onLocked={onLocked} />
      </div>
      <div className="mt-10 overflow-x-auto scroll-quiet" aria-hidden>
        <div className="grid min-w-[44rem] grid-cols-[6.5rem_repeat(7,1fr)] gap-1.5">
          <span />
          {DAYS.map((d) => (
            <span key={d} className="display px-1 pb-1 text-[1.4rem] text-stone">
              {d}
            </span>
          ))}
          {slots.map((s) => (
            <div key={s} className="contents">
              <span className="border-t border-line py-2 text-[13px] font-medium text-stone">{SLOT_LABEL[s]}</span>
              {DAYS.map((d) => (
                <span key={d} className="h-20 rounded-[5px] border border-dashed border-line-strong/70" />
              ))}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function EmptySingle({ slot }: { slot: MealSlot }) {
  return (
    <section aria-labelledby="empty-single" data-testid="empty-single">
      <h1 id="empty-single" className="display max-w-2xl text-[2.6rem] sm:text-[3.6rem]">
        Three {SLOT_LABEL[slot].toLowerCase()} ideas from what you have.
      </h1>
      <p className="mt-4 max-w-xl text-[14px] leading-relaxed text-stone">
        Each dish is portioned to this meal&apos;s share of your daily macros. Open one for exact gram weights, or swap any ingredient and the nutrition is recalculated.
      </p>
    </section>
  );
}

/** Only shown when the backend can't be reached. */
function OfflinePill({ health, waking }: { health: HealthResponse | null | "loading"; waking: boolean }) {
  if (waking) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md bg-ochre-wash px-2.5 py-1 text-[12px] font-medium text-ochre-ink" title="The MenuGoblin kitchen was asleep and is starting up" data-testid="status-pill" role="status">
        <LoaderCircle className="size-3.5 animate-spin" aria-hidden /> Waking up
      </span>
    );
  }
  if (health !== null) return null;
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md bg-brick-wash px-2.5 py-1 text-[12px] font-medium text-brick" title="MenuGoblin can't be reached right now" data-testid="status-pill">
      <WifiOff className="size-3.5" /> Offline
    </span>
  );
}
