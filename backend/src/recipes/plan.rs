//! Meal cadence: how daily targets are divided across the chosen meal slots.
//!
//! Each slot has a relative weight ([`MealSlot::weight`]). Shares are the
//! weights normalized across only the selected slots, so they always sum to 1
//! and every macro target is divided by the same proportions.

use crate::nutrition::Macros;
use crate::recipes::model::{MealSlot, NutritionTargets, SlotShare};

pub const MIN_SLOTS: usize = 2;
/// How far a swapped meal's target may move from its nominal share to absorb
/// the rest of the day's actual totals.
pub const SWAP_ADJUST_RANGE: (f64, f64) = (0.7, 1.3);

/// De-duplicate and order slots by time of day.
pub fn normalize_slots(slots: &[MealSlot]) -> Vec<MealSlot> {
    let mut out: Vec<MealSlot> = MealSlot::ALL.iter().copied().filter(|s| slots.contains(s)).collect();
    out.dedup();
    out
}

/// Share of the daily targets for each slot, in time-of-day order.
pub fn slot_shares(slots: &[MealSlot]) -> Vec<(MealSlot, f64)> {
    let slots = normalize_slots(slots);
    let total: f64 = slots.iter().map(|s| s.weight()).sum();
    if total <= 0.0 {
        return Vec::new();
    }
    slots.iter().map(|s| (*s, s.weight() / total)).collect()
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

/// Per-serving targets for one slot.
pub fn slot_targets(daily: &NutritionTargets, share: f64) -> NutritionTargets {
    NutritionTargets {
        calories: (daily.calories * share).round(),
        protein_g: round1(daily.protein_g * share),
        carbs_g: daily.carbs_g.map(|c| round1(c * share)),
        fat_g: daily.fat_g.map(|f| round1(f * share)),
        priority: daily.priority,
    }
}

pub fn slot_share_table(daily: &NutritionTargets, slots: &[MealSlot]) -> Vec<SlotShare> {
    slot_shares(slots)
        .into_iter()
        .map(|(slot, share)| SlotShare { slot, share: (share * 1000.0).round() / 1000.0, targets: slot_targets(daily, share) })
        .collect()
}

/// Target for a replacement meal so the day lands on its daily targets given
/// the other meals' actual per-serving macros. Each macro is clamped to
/// [`SWAP_ADJUST_RANGE`] of the slot's nominal target so one meal never has to
/// absorb an unrealistic gap.
pub fn remaining_targets(daily: &NutritionTargets, nominal: &NutritionTargets, others: &[Macros]) -> NutritionTargets {
    let sum = others.iter().fold(Macros::default(), |acc, m| acc + *m);
    let (lo, hi) = SWAP_ADJUST_RANGE;
    let fit = |daily_v: f64, used: f64, nominal_v: f64| -> f64 {
        if nominal_v <= 0.0 {
            return nominal_v;
        }
        (daily_v - used).clamp(nominal_v * lo, nominal_v * hi)
    };
    NutritionTargets {
        calories: fit(daily.calories, sum.calories, nominal.calories).round(),
        protein_g: round1(fit(daily.protein_g, sum.protein_g, nominal.protein_g)),
        carbs_g: match (daily.carbs_g, nominal.carbs_g) {
            (Some(d), Some(n)) => Some(round1(fit(d, sum.carbs_g, n))),
            _ => None,
        },
        fat_g: match (daily.fat_g, nominal.fat_g) {
            (Some(d), Some(n)) => Some(round1(fit(d, sum.fat_g, n))),
            _ => None,
        },
        priority: daily.priority,
    }
}
