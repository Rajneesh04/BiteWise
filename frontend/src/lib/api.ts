import type {
  ClientConfig,
  DailyTargets,
  FieldError,
  HealthResponse,
  Me,
  MealSlot,
  Menu,
  PlanPage,
  PlannedMeal,
  Preferences,
  QuotaKind,
  QuotaWindow,
  Recipe,
  SavedImportResult,
  SavedRecipe,
  ServerSavedRecipe,
  StoredPlan,
  SubstitutionResponse,
  TargetPriority,
  Unit,
  WeekPlan,
  WeekProgress,
} from "./types";

/** The quota a request ran into (`error.quota` on 403 sign_in_required / 429 quota_exceeded). */
export interface QuotaInfo {
  kind: QuotaKind;
  limit: number | null;
  used: number;
  window: QuotaWindow;
  resets_at: string | null;
}

interface ErrorBody {
  code?: string;
  message?: string;
  fields?: FieldError[];
  retry_after_secs?: number;
  feature?: string;
  quota?: QuotaInfo;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string,
    public readonly fields: FieldError[] = [],
    public readonly retryAfterSecs?: number,
    /** Locked feature that caused a `sign_in_required`, e.g. "special_requests". */
    public readonly feature?: string,
    public readonly quota?: QuotaInfo,
  ) {
    super(message);
    this.name = "ApiError";
  }

  static fromBody(status: number, err: ErrorBody): ApiError {
    return new ApiError(err.message ?? `Request failed (${status}).`, status, err.code ?? "error", err.fields ?? [], err.retry_after_secs, err.feature, err.quota);
  }
}

/** Errors the account UI answers with a dialog (sign-in prompt or quota) instead of an inline message. */
export const isGateError = (e: unknown): e is ApiError => e instanceof ApiError && (e.code === "sign_in_required" || e.code === "quota_exceeded");

/** Trimmed request, or undefined when empty (so the field is left out). */
export function cleanRequest(r?: string | null): string | undefined {
  const t = (r ?? "").replace(/\s+/g, " ").trim();
  return t ? t.slice(0, 300) : undefined;
}

export const MESSAGES = {
  network: "Can't reach MenuGoblin right now. Check your connection and try again.",
  unavailable: "The MenuGoblin kitchen is temporarily unavailable. Please try again in a minute.",
  timeout: "Your week took too long to cook. Please try again.",
  dropped: "The connection dropped while your week was cooking. Please try again.",
};

/** Turn any failed response into an ApiError with a human message. */
export async function toApiError(res: Response): Promise<ApiError> {
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    /* non-JSON error body */
  }
  const err = (body as { error?: ErrorBody } | null)?.error;
  if (err?.message) return ApiError.fromBody(res.status, err);
  if (res.status >= 500) {
    return new ApiError(MESSAGES.unavailable, res.status, "backend_unavailable");
  }
  return new ApiError(`Request failed (${res.status}).`, res.status, "http_error");
}

function isAbort(e: unknown) {
  return (e as Error)?.name === "AbortError";
}

async function send(path: string, body: unknown, signal?: AbortSignal, headers: Record<string, string> = {}): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal,
    });
  } catch (e) {
    if (isAbort(e)) throw e;
    if ((e as Error)?.name === "TimeoutError") throw new ApiError(MESSAGES.timeout, 0, "client_timeout");
    throw new ApiError(MESSAGES.network, 0, "network");
  }
  if (!res.ok) throw await toApiError(res);
  return res;
}

async function post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const res = await send(path, body, signal);
  return (await res.json()) as T;
}

/** Longest the browser waits for a whole week (the server gives up first). */
export const WEEK_CLIENT_TIMEOUT_MS = 240_000;

type StreamEvent =
  | ({ type: "progress" } & WeekProgress)
  | { type: "ping" }
  | { type: "result"; plan: WeekPlan }
  | { type: "error"; status: number; error: ErrorBody };

/** Read an NDJSON week stream: report progress, return the plan or throw the error event. */
export async function readWeekStream(body: ReadableStream<Uint8Array>, onProgress?: (p: WeekProgress) => void): Promise<WeekPlan> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const handle = (line: string): WeekPlan | null => {
    if (!line.trim()) return null;
    const ev = JSON.parse(line) as StreamEvent;
    if (ev.type === "progress") {
      const { type: _t, ...p } = ev;
      void _t;
      onProgress?.(p as WeekProgress);
    } else if (ev.type === "result") {
      return ev.plan;
    } else if (ev.type === "error") {
      throw ApiError.fromBody(ev.status, ev.error);
    }
    return null;
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (value) buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        const plan = handle(line);
        if (plan) return plan;
      }
      if (done) break;
    }
    const plan = handle(buffer);
    if (plan) return plan;
  } catch (e) {
    if (e instanceof ApiError || isAbort(e)) throw e;
    if ((e as Error)?.name === "TimeoutError") throw new ApiError(MESSAGES.timeout, 0, "client_timeout");
    throw new ApiError(MESSAGES.dropped, 0, "stream_dropped");
  } finally {
    reader.releaseLock();
  }
  throw new ApiError(MESSAGES.dropped, 0, "stream_dropped");
}

async function getJson<T>(path: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { cache: "no-store" });
  } catch {
    throw new ApiError(MESSAGES.network, 0, "network");
  }
  if (!res.ok) throw await toApiError(res);
  return (await res.json()) as T;
}

/** A saved dish from the account in the shape the UI keeps (same as the browser list). */
export const fromServerSaved = (s: ServerSavedRecipe): SavedRecipe => ({ recipe: s.recipe, savedAt: s.saved_at });

/** Plans per page in My plans (the backend allows 1–50). */
export const PLANS_PAGE_SIZE = 20;
/** Most saved dishes an account keeps, and the most one import may carry (docs/freemium.md §9). */
export const MAX_SAVED = 200;
/** Import bodies stay well under the proxy's 512 KB cap; larger lists go in several requests. */
export const IMPORT_CHUNK_BYTES = 400 * 1024;

/** Split recipes into import batches of at most `maxBytes` of JSON each (one recipe per batch at least). */
export function importBatches(recipes: Recipe[], maxBytes = IMPORT_CHUNK_BYTES): Recipe[][] {
  const out: Recipe[][] = [];
  let batch: Recipe[] = [];
  let size = 0;
  for (const r of recipes.slice(0, MAX_SAVED)) {
    const n = new TextEncoder().encode(JSON.stringify(r)).length + 1;
    if (batch.length && size + n > maxBytes) {
      out.push(batch);
      batch = [];
      size = 0;
    }
    batch.push(r);
    size += n;
  }
  if (batch.length) out.push(batch);
  return out;
}

export function plansPath(before?: string | null, limit = PLANS_PAGE_SIZE): string {
  const q = new URLSearchParams({ limit: String(limit) });
  if (before) q.set("before", before);
  return `/api/plans?${q.toString()}`;
}

export const api = {
  /** Who the caller is, their features and quotas. Null when it can't be loaded. */
  async getMe(): Promise<Me | null> {
    try {
      return await getJson<Me>("/api/me");
    } catch {
      return null;
    }
  },

  /** The caller's most recent week, or null when there is none. */
  async getLatestPlan(): Promise<StoredPlan | null> {
    try {
      return await getJson<StoredPlan>("/api/plans/latest");
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    }
  },

  /** One stored week of the caller, or null when it isn't theirs or doesn't exist. */
  async getPlan(id: string): Promise<StoredPlan | null> {
    try {
      return await getJson<StoredPlan>(`/api/plans/${encodeURIComponent(id)}`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    }
  },

  /** One page of the caller's weeks, newest first. Pass `next_before` from the previous page. */
  listPlans(before?: string | null, limit = PLANS_PAGE_SIZE): Promise<PlanPage> {
    return getJson<PlanPage>(plansPath(before, limit));
  },

  /** Delete one of the caller's weeks (404 not_found when it isn't theirs). */
  async deletePlan(id: string): Promise<void> {
    await send(`/api/plans/${encodeURIComponent(id)}/delete`, {});
  },

  /** The account's saved dishes, newest first (members only). */
  async getSaved(): Promise<SavedRecipe[]> {
    const r = await getJson<{ items: ServerSavedRecipe[] }>("/api/saved");
    return (r.items ?? []).map(fromServerSaved);
  },

  /** Save (or refresh) one dish in the account. Returns the server's copy (nutrition recomputed). */
  async saveRemote(recipe: Recipe): Promise<SavedRecipe> {
    return fromServerSaved(await post<ServerSavedRecipe>("/api/saved", { recipe }));
  },

  /** Move the browser's saved dishes into the account (bulk upsert). Large lists are sent in batches. */
  async importSaved(recipes: Recipe[]): Promise<{ imported: number; skipped: number; items: SavedRecipe[] }> {
    let imported = 0;
    let skipped = 0;
    let items: SavedRecipe[] = [];
    for (const batch of importBatches(recipes)) {
      const r = await post<SavedImportResult>("/api/saved/import", { recipes: batch });
      imported += r.imported ?? 0;
      skipped += r.skipped ?? 0;
      items = (r.items ?? []).map(fromServerSaved);
    }
    return { imported, skipped, items };
  },

  /** Remove one dish from the account (204 also when it wasn't saved). */
  async unsaveRemote(recipeId: string): Promise<void> {
    await send(`/api/saved/${encodeURIComponent(recipeId)}/delete`, {});
  },

  /** A one-time nonce and the Google client id (null when Google sign-in is off). */
  async authNonce(): Promise<{ nonce: string | null; clientId: string | null }> {
    try {
      const res = await fetch("/api/auth/nonce", { cache: "no-store" });
      if (res.ok) return (await res.json()) as { nonce: string | null; clientId: string | null };
    } catch {
      /* fall through */
    }
    return { nonce: null, clientId: null };
  },

  /** Exchange a Google ID token for a session. */
  googleSignIn(credential: string) {
    return post<Me>("/api/auth/google", { credential });
  },

  /** Development / e2e sign-in (only when the server has BITEWISE_DEV_LOGIN=1). */
  devSignIn(email: string, name?: string) {
    return post<Me>("/api/auth/dev", { email, name });
  },

  async signOut(): Promise<void> {
    await send("/api/auth/logout", {});
  },

  async health(): Promise<HealthResponse | null> {
    try {
      const res = await fetch("/api/health", { cache: "no-store" });
      return res.ok ? ((await res.json()) as HealthResponse) : null;
    } catch {
      return null;
    }
  },

  createMenu(
    preferences: Preferences,
    avoidRecipeNames: string[] = [],
    variation = 0,
    count = 3,
    mealSlot: MealSlot | null = null,
    signal?: AbortSignal,
    request?: string,
  ) {
    return post<Menu>(
      "/api/menu",
      { preferences, avoid_recipe_names: avoidRecipeNames, variation, count, meal_slot: mealSlot, request: cleanRequest(request) },
      signal,
    );
  },

  regenerate(recipeId: string, preferences: Preferences, avoidRecipeNames: string[], variation: number, mealSlot: MealSlot | null = null, request?: string) {
    return post<Recipe>(`/api/recipes/${encodeURIComponent(recipeId)}/regenerate`, {
      preferences,
      avoid_recipe_names: avoidRecipeNames,
      variation,
      meal_slot: mealSlot,
      request: cleanRequest(request),
    });
  },

  /** Runtime settings for the browser (Turnstile site key). */
  async clientConfig(): Promise<ClientConfig> {
    try {
      const res = await fetch("/api/client-config", { cache: "no-store" });
      if (res.ok) return (await res.json()) as ClientConfig;
    } catch {
      /* fall through */
    }
    return { turnstileSiteKey: null };
  },

  /**
   * Full plan, streamed with progress. `meal_slots` is passed through to the model prompt; daily
   * targets are split across only those slots. Abort `signal` to cancel (the server stops too).
   */
  async createWeek(
    req: {
      preferences: Preferences;
      daily: DailyTargets;
      priority: TargetPriority;
      mealSlots: MealSlot[];
      variation: number;
      avoidRecipeNames?: string[];
      /** Free-text wish for the week. */
      request?: string;
    },
    opts: { signal?: AbortSignal; onProgress?: (p: WeekProgress) => void; turnstileToken?: string | null } = {},
  ): Promise<WeekPlan> {
    const signal = AbortSignal.any([...(opts.signal ? [opts.signal] : []), AbortSignal.timeout(WEEK_CLIENT_TIMEOUT_MS)]);
    const res = await send(
      "/api/week/stream",
      {
        preferences: req.preferences,
        daily_targets: { ...req.daily, priority: req.priority },
        meal_slots: req.mealSlots,
        days: 7,
        variation: req.variation,
        avoid_recipe_names: req.avoidRecipeNames ?? [],
        request: cleanRequest(req.request),
      },
      signal,
      opts.turnstileToken ? { "x-turnstile-token": opts.turnstileToken } : {},
    );
    if (!res.body) throw new ApiError(MESSAGES.dropped, 0, "stream_dropped");
    return readWeekStream(res.body, opts.onProgress);
  },

  /**
   * Regenerate one meal of a stored plan. The server loads the plan by id (it must belong to the
   * caller), sizes the dish to what the day still needs, saves the plan and returns the new meal.
   */
  swapWeekMeal(req: {
    planId: string;
    /** Day index, 0 = Monday. */
    day: number;
    slot: MealSlot;
    avoidRecipeNames: string[];
    variation: number;
    /** What to put in this meal's place ("something with paneer"). Members only. */
    request?: string;
  }) {
    return post<PlannedMeal>("/api/week/meals/swap", {
      plan_id: req.planId,
      day: req.day,
      slot: req.slot,
      avoid_recipe_names: req.avoidRecipeNames,
      variation: req.variation,
      request: cleanRequest(req.request),
    });
  },

  substitutions(recipe: Recipe, ingredient: string, preferences: Preferences) {
    return post<SubstitutionResponse>(`/api/recipes/${encodeURIComponent(recipe.id)}/substitutions`, {
      preferences,
      recipe,
      ingredient,
    });
  },

  swap(recipe: Recipe, ingredient: string, replacement: { name: string; quantity: number; unit: Unit }, preferences: Preferences) {
    return post<Recipe>(`/api/recipes/${encodeURIComponent(recipe.id)}/swap`, {
      preferences,
      recipe,
      ingredient,
      replacement,
    });
  },
};
