// Mirrors the Rust API schema (backend/src/recipes/model.rs).

export type Unit = "g" | "kg" | "ml" | "l" | "tsp" | "tbsp" | "cup" | "piece" | "pinch";
export type HealthGoal = "high_protein" | "weight_management" | "balanced" | "use_it_up" | "custom";
export type TargetPriority = "calories" | "protein" | "balance";
export type Cuisine = "indian" | "asian" | "mediterranean" | "continental" | "surprise";
export type DietPreference = "vegetarian" | "high_protein_veg" | "eggetarian" | "vegan" | "no_preference";
export type MealSlot = "breakfast" | "lunch" | "snack" | "dinner";
export type IngredientCategory =
  | "grain"
  | "legume"
  | "protein"
  | "dairy"
  | "fat"
  | "vegetable"
  | "aromatic"
  | "fruit"
  | "herb"
  | "nut"
  | "seed"
  | "condiment"
  | "spice";

export interface NutritionTargets {
  calories: number;
  protein_g: number;
  carbs_g: number | null;
  fat_g: number | null;
  priority: TargetPriority;
}

export interface Preferences {
  ingredients: string[];
  include_pantry_staples: boolean;
  goal: HealthGoal;
  targets: NutritionTargets;
  max_cook_minutes: 10 | 20 | 40;
  cuisine: Cuisine;
  /** Several cuisine styles; takes precedence over `cuisine` when non-empty. */
  cuisines: Cuisine[];
  diet: DietPreference;
  allergies: string[];
  avoid: string[];
  servings: number;
}

export interface Macros {
  calories: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
}

export type NutritionStatus = "verified" | "partial" | "unverifiable";

export interface NutritionReport {
  per_serving: Macros;
  total: Macros;
  servings: number;
  status: NutritionStatus;
  is_estimate: boolean;
  unverified_ingredients: string[];
  notes: string[];
}

export interface RecipeIngredient {
  name: string;
  quantity: number;
  unit: Unit;
  pantry_staple: boolean;
  needs_shopping: boolean;
  nutrition_match: string | null;
  category?: IngredientCategory | null;
}

export interface SubstitutionHint {
  ingredient: string;
  alternative: string;
  note: string;
}

export type TargetStatus = "on_target" | "near_target" | "off_target" | "infeasible" | "unverifiable";

export interface TargetCheck {
  status: TargetStatus;
  calories_delta_pct: number | null;
  protein_delta_g: number | null;
  explanations: string[];
}

export type AllergenStatus = "not_applicable" | "no_conflicts_found" | "uncertain";

export interface SafetyReport {
  allergen_status: AllergenStatus;
  diet_verified: boolean;
  notes: string[];
}

export interface GenerationSource {
  mode: "live" | "demo";
  provider: string;
  model: string;
}

export interface Recipe {
  id: string;
  name: string;
  traditional_name?: string | null;
  description: string;
  cuisine: string;
  servings: number;
  prep_minutes: number;
  cook_minutes: number;
  ingredients: RecipeIngredient[];
  steps: string[];
  match_reasons: string[];
  substitutions: SubstitutionHint[];
  /** Null when the caller can't see macros (guests); see `locked` on the containing plan or menu. */
  nutrition: (NutritionReport & { lines?: unknown[] }) | null;
  target_check: TargetCheck | null;
  safety: SafetyReport;
  /** Never sent by the public API any more; kept optional for plans saved by older versions. */
  source?: GenerationSource;
}

export interface Menu {
  id: string;
  recipes: Recipe[];
  source?: GenerationSource;
  warnings: string[];
  /** Features stripped from this response for the caller, e.g. ["macros"]. */
  locked?: string[];
}

export interface SubstituteOption {
  name: string;
  quantity: number;
  unit: Unit;
  reason: string;
  per_serving_after: Macros | null;
  calories_change_per_serving: number | null;
  protein_change_per_serving: number | null;
}

export interface SubstitutionResponse {
  recipe_id: string;
  ingredient: string;
  options: SubstituteOption[];
}

export interface HealthResponse {
  status: string;
  demo: boolean;
}

// ----- accounts and quotas (docs/freemium.md §1, §5) -----

export type Tier = "guest" | "member" | "admin";

export interface Features {
  macros: boolean;
  pdf: boolean;
  export: boolean;
  import: boolean;
  custom_targets: boolean;
  special_requests: boolean;
  cuisines: boolean;
  ingredient_swaps: boolean;
  max_slots: number;
}

/** A boolean feature that can be locked. */
export type FeatureFlag = Exclude<keyof Features, "max_slots">;

export type QuotaKind = "week" | "meal_swap" | "dish" | "substitution";
export type QuotaWindow = "lifetime" | "day" | "30d";

export interface Quota {
  kind: QuotaKind;
  /** null = unlimited. */
  limit: number | null;
  used: number;
  remaining: number | null;
  window: QuotaWindow;
  resets_at: string | null;
}

export interface MeUser {
  email: string;
  name: string;
  picture: string | null;
}

export interface Me {
  user: MeUser | null;
  tier: Tier;
  features: Features;
  quotas: Quota[];
}

/** The week request a stored plan was generated from (only the fields the UI reads back). */
export interface StoredWeekRequest {
  daily_targets?: Partial<NutritionTargets>;
  meal_slots?: MealSlot[];
  request?: string | null;
}

/** `GET /api/plans/latest` and `GET /api/plans/{id}`. */
export interface StoredPlan {
  plan: WeekPlan;
  preferences: Preferences;
  /** The free-text wish the week was planned with (an object form is accepted too). */
  request: string | StoredWeekRequest | null;
  /** RFC 3339 UTC (sent by the backend since v1.1; optional for older responses and tests). */
  created_at?: string;
  updated_at?: string;
}

/** One row of `GET /api/plans` (docs/freemium.md §9). */
export interface PlanSummary {
  id: string;
  created_at: string;
  updated_at: string;
  meal_slots: MealSlot[];
  days: number;
  /** Up to 3 distinct dish names from the first day, in slot order. */
  preview: string[];
  request: string | null;
}

/** `GET /api/plans?limit=&before=`: newest first; `next_before` is an opaque cursor. */
export interface PlanPage {
  items: PlanSummary[];
  next_before: string | null;
}

/** One saved dish as the account stores it (`GET/POST /api/saved`). */
export interface ServerSavedRecipe {
  recipe: Recipe;
  saved_at: string;
}

/** `POST /api/saved/import`. */
export interface SavedImportResult {
  imported: number;
  skipped: number;
  items: ServerSavedRecipe[];
}

/** Progress events from POST /api/week/stream. */
export type WeekProgress =
  | { stage: "planning"; attempt: number }
  | { stage: "writing"; done: number; total: number }
  | { stage: "checking" }
  | { stage: "fixing"; done: number; total: number };

export interface ClientConfig {
  turnstileSiteKey: string | null;
}

export interface FieldError {
  field: string;
  message: string;
}

export interface SavedRecipe {
  recipe: Recipe;
  savedAt: string;
}

/** Daily per-person macro targets used by the weekly planner. All four are set. */
export interface DailyTargets {
  calories: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
}

export interface SlotShare {
  slot: MealSlot;
  share: number;
  targets: NutritionTargets;
}

export interface PlannedMeal {
  slot: MealSlot;
  share: number;
  targets: NutritionTargets;
  recipe: Recipe;
  repeat: boolean;
}

export interface DayPlan {
  index: number;
  name: string;
  meals: PlannedMeal[];
}

export interface WeekPlan {
  id: string;
  days: DayPlan[];
  meal_slots: MealSlot[];
  slot_shares: SlotShare[];
  daily_targets: NutritionTargets;
  source?: GenerationSource;
  warnings: string[];
  /** Features stripped from this response for the caller, e.g. ["macros"]. */
  locked?: string[];
}
