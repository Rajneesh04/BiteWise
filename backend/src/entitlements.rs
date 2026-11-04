//! Tiers, features and quotas: the single source of truth for what guests,
//! members and admins may do. The frontend reads these through `GET /api/me`
//! and never hardcodes limits.

use chrono::{DateTime, Duration, FixedOffset, NaiveTime, TimeZone, Utc};
use serde::{Deserialize, Serialize};

use crate::recipes::model::{Cuisine, HealthGoal, MealSlot, NutritionTargets, Preferences};
use crate::recipes::plan::{normalize_slots, slot_shares, slot_targets};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Tier {
    Guest,
    Member,
    Admin,
}

impl Tier {
    pub fn as_str(self) -> &'static str {
        match self {
            Tier::Guest => "guest",
            Tier::Member => "member",
            Tier::Admin => "admin",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QuotaKind {
    /// A new 7-day plan.
    Week,
    /// Swapping one meal of a week.
    MealSwap,
    /// One single-dish menu or one "New dish" regenerate.
    Dish,
    /// AI ingredient alternatives.
    Substitution,
}

impl QuotaKind {
    pub const ALL: [QuotaKind; 4] = [QuotaKind::Week, QuotaKind::MealSwap, QuotaKind::Dish, QuotaKind::Substitution];

    pub fn as_str(self) -> &'static str {
        match self {
            QuotaKind::Week => "week",
            QuotaKind::MealSwap => "meal_swap",
            QuotaKind::Dish => "dish",
            QuotaKind::Substitution => "substitution",
        }
    }

    /// Plural noun for messages ("weeks", "meal swaps").
    fn noun(self, n: u32) -> &'static str {
        match (self, n == 1) {
            (QuotaKind::Week, true) => "week",
            (QuotaKind::Week, false) => "weeks",
            (QuotaKind::MealSwap, true) => "meal swap",
            (QuotaKind::MealSwap, false) => "meal swaps",
            (QuotaKind::Dish, true) => "dish idea",
            (QuotaKind::Dish, false) => "dish ideas",
            (QuotaKind::Substitution, true) => "ingredient swap",
            (QuotaKind::Substitution, false) => "ingredient swaps",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Window {
    #[serde(rename = "lifetime")]
    Lifetime,
    /// Resets at 00:00 Asia/Kolkata.
    #[serde(rename = "day")]
    Day,
    /// Rolling 30 days.
    #[serde(rename = "30d")]
    Rolling30d,
}

/// A quota rule. `limit: None` = unlimited; `Some(0)` = locked.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct QuotaRule {
    pub kind: QuotaKind,
    pub limit: Option<u32>,
    pub window: Window,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Features {
    pub macros: bool,
    pub pdf: bool,
    pub export: bool,
    pub import: bool,
    pub custom_targets: bool,
    pub special_requests: bool,
    pub cuisines: bool,
    pub ingredient_swaps: bool,
    pub max_slots: usize,
}

/// Features a request can need, by their `/api/me` names.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Feature {
    Macros,
    CustomTargets,
    SpecialRequests,
    Cuisines,
    IngredientSwaps,
    MaxSlots,
}

impl Feature {
    pub fn as_str(self) -> &'static str {
        match self {
            Feature::Macros => "macros",
            Feature::CustomTargets => "custom_targets",
            Feature::SpecialRequests => "special_requests",
            Feature::Cuisines => "cuisines",
            Feature::IngredientSwaps => "ingredient_swaps",
            Feature::MaxSlots => "max_slots",
        }
    }
}

impl Features {
    pub fn allows(&self, f: Feature) -> bool {
        match f {
            Feature::Macros => self.macros,
            Feature::CustomTargets => self.custom_targets,
            Feature::SpecialRequests => self.special_requests,
            Feature::Cuisines => self.cuisines,
            Feature::IngredientSwaps => self.ingredient_swaps,
            Feature::MaxSlots => true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TierConfig {
    pub tier: Tier,
    pub features: Features,
    pub quotas: [QuotaRule; 4],
}

impl TierConfig {
    pub fn quota(&self, kind: QuotaKind) -> QuotaRule {
        *self.quotas.iter().find(|q| q.kind == kind).expect("every kind is configured")
    }
}

const fn rule(kind: QuotaKind, limit: Option<u32>, window: Window) -> QuotaRule {
    QuotaRule { kind, limit, window }
}

pub const GUEST: TierConfig = TierConfig {
    tier: Tier::Guest,
    features: Features {
        macros: false,
        pdf: false,
        export: false,
        import: false,
        // Customisation is open to guests at launch (2026-11-04). The flags are
        // still enforced when set to false.
        custom_targets: true,
        special_requests: true,
        cuisines: true,
        ingredient_swaps: true,
        max_slots: 4,
    },
    quotas: [
        rule(QuotaKind::Week, Some(1), Window::Lifetime),
        rule(QuotaKind::MealSwap, Some(3), Window::Lifetime),
        rule(QuotaKind::Dish, Some(3), Window::Day),
        rule(QuotaKind::Substitution, Some(3), Window::Day),
    ],
};

const MEMBER_FEATURES: Features = Features {
    macros: true,
    pdf: true,
    export: true,
    import: true,
    custom_targets: true,
    special_requests: true,
    cuisines: true,
    ingredient_swaps: true,
    max_slots: 4,
};

pub const MEMBER: TierConfig = TierConfig {
    tier: Tier::Member,
    features: MEMBER_FEATURES,
    quotas: [
        rule(QuotaKind::Week, Some(4), Window::Rolling30d),
        rule(QuotaKind::MealSwap, Some(40), Window::Rolling30d),
        rule(QuotaKind::Dish, Some(20), Window::Day),
        rule(QuotaKind::Substitution, Some(20), Window::Day),
    ],
};

/// A member with no quotas (windows kept for usage display).
pub const ADMIN: TierConfig = TierConfig {
    tier: Tier::Admin,
    features: MEMBER_FEATURES,
    quotas: [
        rule(QuotaKind::Week, None, Window::Rolling30d),
        rule(QuotaKind::MealSwap, None, Window::Rolling30d),
        rule(QuotaKind::Dish, None, Window::Day),
        rule(QuotaKind::Substitution, None, Window::Day),
    ],
};

pub fn config(tier: Tier) -> &'static TierConfig {
    match tier {
        Tier::Guest => &GUEST,
        Tier::Member => &MEMBER,
        Tier::Admin => &ADMIN,
    }
}

/// Runtime entitlements. The tier configs are the hardcoded constants above
/// (replaceable in code, e.g. tests); the environment overrides only the IP
/// limit and the admin list.
#[derive(Debug, Clone)]
pub struct EntitlementSettings {
    /// `BITEWISE_GUEST_WEEKS_PER_IP`: guest weeks per hashed client IP per rolling 30 days; 0 disables.
    pub guest_weeks_per_ip: u32,
    /// `BITEWISE_ADMIN_EMAILS`, lowercased.
    pub admin_emails: Vec<String>,
    pub guest: TierConfig,
    pub member: TierConfig,
    pub admin: TierConfig,
}

impl Default for EntitlementSettings {
    fn default() -> Self {
        Self { guest_weeks_per_ip: 3, admin_emails: Vec::new(), guest: GUEST, member: MEMBER, admin: ADMIN }
    }
}

impl EntitlementSettings {
    pub fn from_env() -> Result<Self, String> {
        let per_ip = match std::env::var("BITEWISE_GUEST_WEEKS_PER_IP").ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty()) {
            Some(v) => v.parse::<u32>().map_err(|_| format!("invalid BITEWISE_GUEST_WEEKS_PER_IP: {v}"))?,
            None => 3,
        };
        let admins = std::env::var("BITEWISE_ADMIN_EMAILS").unwrap_or_default();
        Ok(Self { guest_weeks_per_ip: per_ip, admin_emails: parse_emails(&admins), ..Self::default() })
    }

    pub fn tier(&self, tier: Tier) -> &TierConfig {
        match tier {
            Tier::Guest => &self.guest,
            Tier::Member => &self.member,
            Tier::Admin => &self.admin,
        }
    }

    pub fn is_admin(&self, email: &str) -> bool {
        let e = email.trim().to_lowercase();
        !e.is_empty() && self.admin_emails.contains(&e)
    }

    pub fn with_admins(mut self, list: &str) -> Self {
        self.admin_emails = parse_emails(list);
        self
    }
}

fn parse_emails(list: &str) -> Vec<String> {
    list.split(',').map(|s| s.trim().to_lowercase()).filter(|s| !s.is_empty()).collect()
}

// ---------- goal presets ----------

/// Daily targets of the goal presets (mirrors the frontend's `GOAL_PRESETS`).
/// Guests may only use these exact numbers.
pub const GOAL_PRESETS: [(HealthGoal, f64, f64, f64, f64); 3] = [
    (HealthGoal::HighProtein, 2600.0, 180.0, 290.0, 78.0),
    (HealthGoal::WeightManagement, 1700.0, 150.0, 150.0, 55.0),
    (HealthGoal::Balanced, 2100.0, 110.0, 250.0, 75.0),
];

fn preset_targets(p: &(HealthGoal, f64, f64, f64, f64), priority: crate::recipes::model::TargetPriority) -> NutritionTargets {
    NutritionTargets { calories: p.1, protein_g: p.2, carbs_g: Some(p.3), fat_g: Some(p.4), priority }
}

/// The preset for a goal (balanced for goals without one).
pub fn preset_for(goal: HealthGoal, priority: crate::recipes::model::TargetPriority) -> NutritionTargets {
    let p = GOAL_PRESETS.iter().find(|p| p.0 == goal).unwrap_or(&GOAL_PRESETS[2]);
    preset_targets(p, priority)
}

fn close(a: f64, b: f64) -> bool {
    (a - b).abs() < 0.051
}

fn same_numbers(a: &NutritionTargets, b: &NutritionTargets) -> bool {
    let opt = |x: Option<f64>, y: Option<f64>| match (x, y) {
        (Some(x), Some(y)) => close(x, y),
        _ => false,
    };
    close(a.calories, b.calories) && close(a.protein_g, b.protein_g) && opt(a.carbs_g, b.carbs_g) && opt(a.fat_g, b.fat_g)
}

/// Daily targets that are exactly a goal preset's numbers (priority is free).
pub fn is_preset_daily(t: &NutritionTargets) -> bool {
    GOAL_PRESETS.iter().any(|p| same_numbers(t, &preset_targets(p, t.priority)))
}

/// Every slot cadence (subset of the four slots) that contains `slot`.
fn cadences_with(slot: MealSlot) -> Vec<Vec<MealSlot>> {
    let others: Vec<MealSlot> = MealSlot::ALL.iter().copied().filter(|s| *s != slot).collect();
    (0..(1u8 << others.len()))
        .map(|mask| {
            let mut v = vec![slot];
            v.extend(others.iter().enumerate().filter(|(i, _)| mask & (1 << i) != 0).map(|(_, s)| *s));
            normalize_slots(&v)
        })
        .collect()
}

/// Per-meal targets that some goal preset produces for `slot` in some cadence
/// (the frontend's single-dish targets). `slot: None` accepts any slot.
pub fn is_preset_meal(t: &NutritionTargets, slot: Option<MealSlot>) -> bool {
    let slots: Vec<MealSlot> = slot.map(|s| vec![s]).unwrap_or_else(|| MealSlot::ALL.to_vec());
    GOAL_PRESETS.iter().any(|p| {
        let daily = preset_targets(p, t.priority);
        slots.iter().any(|&s| {
            cadences_with(s).iter().any(|cad| {
                let share = slot_shares(cad).into_iter().find(|(x, _)| *x == s).map(|(_, v)| v).unwrap_or(1.0);
                same_numbers(t, &slot_targets(&daily, share))
            })
        })
    })
}

/// Per-meal targets a guest gets when the client sent other numbers: the
/// goal's preset, sized as the slot's share of lunch + snack + dinner (plus the slot).
pub fn guest_meal_targets(prefs: &Preferences, slot: Option<MealSlot>) -> NutritionTargets {
    let slot = slot.unwrap_or(MealSlot::Lunch);
    let daily = preset_for(prefs.goal, prefs.targets.priority);
    let cadence = normalize_slots(&[MealSlot::Lunch, MealSlot::Snack, MealSlot::Dinner, slot]);
    let share = slot_shares(&cadence).into_iter().find(|(x, _)| *x == slot).map(|(_, v)| v).unwrap_or(1.0);
    slot_targets(&daily, share)
}

/// The person picked cuisines (anything other than "surprise me").
pub fn uses_cuisines(p: &Preferences) -> bool {
    p.cuisine != Cuisine::Surprise || p.cuisines.iter().any(|c| *c != Cuisine::Surprise)
}

/// Non-empty free-text request.
pub fn has_request(r: Option<&str>) -> bool {
    r.is_some_and(|t| !t.trim().is_empty())
}

// ---------- time windows (Asia/Kolkata) ----------

pub fn ist() -> FixedOffset {
    FixedOffset::east_opt(5 * 3600 + 30 * 60).expect("valid offset")
}

/// 00:00 IST of the day containing `now`, in UTC.
pub fn ist_day_start(now: DateTime<Utc>) -> DateTime<Utc> {
    let local = now.with_timezone(&ist()).date_naive().and_time(NaiveTime::MIN);
    ist().from_local_datetime(&local).single().map(|d| d.with_timezone(&Utc)).unwrap_or(now)
}

/// IST calendar date of `t` as `YYYY-MM-DD`.
pub fn ist_date(t: DateTime<Utc>) -> String {
    t.with_timezone(&ist()).format("%Y-%m-%d").to_string()
}

pub const ROLLING: i64 = 30;

/// Start of the counting window (`None` = since forever).
pub fn window_start(w: Window, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
    match w {
        Window::Lifetime => None,
        Window::Day => Some(ist_day_start(now)),
        Window::Rolling30d => Some(now - Duration::days(ROLLING)),
    }
}

/// When the next unit frees up. `oldest` = oldest counted use in the window.
pub fn resets_at(w: Window, now: DateTime<Utc>, oldest: Option<DateTime<Utc>>) -> Option<DateTime<Utc>> {
    match w {
        Window::Lifetime => None,
        Window::Day => Some(ist_day_start(now) + Duration::days(1)),
        Window::Rolling30d => oldest.map(|o| o + Duration::days(ROLLING)),
    }
}

/// Usage of one quota for display and errors.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct QuotaStatus {
    pub kind: QuotaKind,
    pub limit: Option<u32>,
    pub used: u32,
    pub remaining: Option<u32>,
    pub window: Window,
    pub resets_at: Option<DateTime<Utc>>,
}

impl QuotaStatus {
    pub fn new(rule: QuotaRule, used: u32, now: DateTime<Utc>, oldest: Option<DateTime<Utc>>) -> Self {
        Self {
            kind: rule.kind,
            limit: rule.limit,
            used,
            remaining: rule.limit.map(|l| l.saturating_sub(used)),
            window: rule.window,
            resets_at: resets_at(rule.window, now, oldest),
        }
    }

    /// `error.quota` payload: `{kind, limit, used, window, resets_at}`.
    pub fn error_json(&self) -> serde_json::Value {
        serde_json::json!({"kind": self.kind, "limit": self.limit, "used": self.used, "window": self.window, "resets_at": self.resets_at})
    }

    /// "You've used your 4 weeks for now. More on 3 Dec."
    pub fn exceeded_message(&self) -> String {
        let limit = self.limit.unwrap_or(0);
        let what = self.kind.noun(limit);
        let when = match self.resets_at {
            Some(t) => format!(" More on {}.", t.with_timezone(&ist()).format("%-d %b")),
            None => String::new(),
        };
        let period = match self.window {
            Window::Day => "for today",
            _ => "for now",
        };
        format!("You've used your {limit} {what} {period}.{when}")
    }

    /// Message for a guest who used up a guest quota.
    pub fn sign_in_message(&self) -> String {
        match (self.kind, self.limit) {
            (QuotaKind::Substitution, _) | (_, Some(0)) => "Sign in with Google (it's free) to use this.".into(),
            (kind, Some(limit)) => {
                format!("You've used your {} free {}. Sign in with Google (it's free) to get more.", limit, kind.noun(limit))
            }
            (_, None) => "Sign in with Google (it's free) to get more.".into(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::recipes::model::TargetPriority;

    #[test]
    fn presets_and_meal_shares_are_recognized() {
        let t = NutritionTargets { calories: 2100.0, protein_g: 110.0, carbs_g: Some(250.0), fat_g: Some(75.0), priority: TargetPriority::Protein };
        assert!(is_preset_daily(&t));
        let custom = NutritionTargets { calories: 2200.0, ..t.clone() };
        assert!(!is_preset_daily(&custom));
        // Lunch in lunch + dinner: 35/65 of the balanced preset.
        let lunch = slot_targets(&t, 35.0 / 65.0);
        assert!(is_preset_meal(&lunch, Some(MealSlot::Lunch)));
        assert!(!is_preset_meal(&lunch, Some(MealSlot::Snack)) || is_preset_meal(&lunch, None));
        assert!(!is_preset_meal(&NutritionTargets::default(), None));
    }

    #[test]
    fn guests_can_customise_but_not_see_macros() {
        let g = EntitlementSettings::default().guest;
        assert!(g.features.custom_targets && g.features.special_requests && g.features.cuisines && g.features.ingredient_swaps);
        assert_eq!(g.features.max_slots, 4);
        assert!(!g.features.macros && !g.features.pdf && !g.features.export && !g.features.import);
        assert_eq!(g.quota(QuotaKind::Week).limit, Some(1));
        assert_eq!(g.quota(QuotaKind::Substitution).limit, Some(3));
        assert!(ADMIN.quotas.iter().all(|q| q.limit.is_none()));
    }

    #[test]
    fn ist_windows() {
        let now = DateTime::parse_from_rfc3339("2026-11-04T20:00:00Z").unwrap().with_timezone(&Utc);
        // 20:00 UTC = 01:30 IST on 5 Nov.
        assert_eq!(ist_date(now), "2026-11-05");
        assert_eq!(ist_day_start(now).to_rfc3339(), "2026-11-04T18:30:00+00:00");
        let q = QuotaStatus::new(MEMBER.quota(QuotaKind::Week), 4, now, Some(now - Duration::days(1)));
        assert_eq!(q.remaining, Some(0));
        assert_eq!(q.exceeded_message(), "You've used your 4 weeks for now. More on 4 Dec.");
    }
}
