import type {
  FieldError,
  HealthResponse,
  Menu,
  Preferences,
  Recipe,
  SubstitutionResponse,
  Unit,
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

const FRIENDLY: Record<string, string> = {
  network: "Can't reach the BiteWise kitchen. Is the backend running on port 8080?",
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
  if (res.status === 502 || res.status === 503 || res.status === 504 || res.status === 500) {
    return new ApiError(FRIENDLY.network, res.status, "backend_unavailable");
  }
  return new ApiError(`Request failed (${res.status}).`, res.status, "http_error");
}

async function post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiError(FRIENDLY.network, 0, "network");
  }
  if (!res.ok) throw await toApiError(res);
  return (await res.json()) as T;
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

  createMenu(preferences: Preferences, avoidRecipeNames: string[] = [], variation = 0, count = 3, signal?: AbortSignal) {
    return post<Menu>("/api/menu", { preferences, avoid_recipe_names: avoidRecipeNames, variation, count }, signal);
  },

  regenerate(recipeId: string, preferences: Preferences, avoidRecipeNames: string[], variation: number) {
    return post<Recipe>(`/api/recipes/${encodeURIComponent(recipeId)}/regenerate`, {
      preferences,
      avoid_recipe_names: avoidRecipeNames,
      variation,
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
