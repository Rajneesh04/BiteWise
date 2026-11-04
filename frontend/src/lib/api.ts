import type {
  ClientConfig,
  DailyTargets,
  FieldError,
  HealthResponse,
  Macros,
  MealSlot,
  Menu,
  PlannedMeal,
  Preferences,
  Recipe,
  SubstitutionResponse,
  TargetPriority,
  Unit,
  WeekPlan,
  WeekProgress,
} from "./types";

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string,
    public readonly fields: FieldError[] = [],
    public readonly retryAfterSecs?: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Trimmed request, or undefined when empty (so the field is left out). */
export function cleanRequest(r?: string | null): string | undefined {
  const t = (r ?? "").replace(/\s+/g, " ").trim();
  return t ? t.slice(0, 300) : undefined;
}

export const MESSAGES = {
  network: "Can't reach BiteWise right now. Check your connection and try again.",
  unavailable: "The BiteWise kitchen is temporarily unavailable. Please try again in a minute.",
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
  const err = (body as { error?: { code?: string; message?: string; fields?: FieldError[]; retry_after_secs?: number } } | null)?.error;
  if (err?.message) {
    return new ApiError(err.message, res.status, err.code ?? "error", err.fields ?? [], err.retry_after_secs);
  }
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
  | { type: "error"; status: number; error: { code: string; message: string; fields?: FieldError[]; retry_after_secs?: number } };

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
      throw new ApiError(ev.error.message, ev.status, ev.error.code, ev.error.fields ?? [], ev.error.retry_after_secs);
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

export const api = {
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

  /** Regenerate one meal; the server sizes it to what the day still needs after `otherMeals`. */
  swapWeekMeal(req: {
    preferences: Preferences;
    daily: DailyTargets;
    priority: TargetPriority;
    mealSlots: MealSlot[];
    slot: MealSlot;
    otherMeals: Macros[];
    /** The day's other recipes, so the new dish doesn't repeat their main protein. */
    otherRecipes: Recipe[];
    avoidRecipeNames: string[];
    variation: number;
    /** What to put in this meal's place ("something with paneer"). */
    request?: string;
  }) {
    return post<PlannedMeal>("/api/week/meals/swap", {
      preferences: req.preferences,
      daily_targets: { ...req.daily, priority: req.priority },
      meal_slots: req.mealSlots,
      slot: req.slot,
      other_meals: req.otherMeals,
      other_recipes: req.otherRecipes,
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
