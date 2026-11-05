//! Public response views. Responses never carry `source` (provider, model,
//! prompt). Callers without `features.macros` get recipes with
//! `nutrition: null`, `target_check: null` and `match_reasons: []`, substitutes without macro
//! deltas, and `"locked": ["macros"]` on the containing week or menu.
//! Stored plans keep everything.

use serde::Serialize;
use serde_json::{Map, Value};

use crate::recipes::model::{Menu, PlannedMeal, Recipe, SubstituteOption, WeekPlan};

/// Remove every `source` key, at any depth.
pub fn strip_source(v: &mut Value) {
    match v {
        Value::Object(m) => {
            m.remove("source");
            m.values_mut().for_each(strip_source);
        }
        Value::Array(a) => a.iter_mut().for_each(strip_source),
        _ => {}
    }
}

fn to_value<T: Serialize>(t: &T) -> Value {
    let mut v = serde_json::to_value(t).unwrap_or(Value::Null);
    strip_source(&mut v);
    v
}

fn hide_recipe_macros(r: &mut Value) {
    if let Value::Object(m) = r {
        m.insert("nutrition".into(), Value::Null);
        m.insert("target_check".into(), Value::Null);
        // Reasons can quote macros ("35 g protein per serving").
        m.insert("match_reasons".into(), Value::Array(vec![]));
    }
}

fn locked(macros: bool) -> Value {
    if macros {
        Value::Array(vec![])
    } else {
        Value::Array(vec![Value::String("macros".into())])
    }
}

pub fn recipe(r: &Recipe, macros: bool) -> Value {
    let mut v = to_value(r);
    if !macros {
        hide_recipe_macros(&mut v);
    }
    v
}

pub fn meal(m: &PlannedMeal, macros: bool) -> Value {
    let mut v = to_value(m);
    if !macros && let Some(r) = v.get_mut("recipe") {
        hide_recipe_macros(r);
    }
    v
}

pub fn week(p: &WeekPlan, macros: bool) -> Value {
    let mut v = to_value(p);
    if !macros && let Some(days) = v.get_mut("days").and_then(Value::as_array_mut) {
        for day in days {
            if let Some(meals) = day.get_mut("meals").and_then(Value::as_array_mut) {
                for m in meals {
                    if let Some(r) = m.get_mut("recipe") {
                        hide_recipe_macros(r);
                    }
                }
            }
        }
    }
    if let Value::Object(m) = &mut v {
        m.insert("locked".into(), locked(macros));
    }
    v
}

pub fn menu(menu: &Menu, macros: bool) -> Value {
    let mut v = to_value(menu);
    if !macros && let Some(rs) = v.get_mut("recipes").and_then(Value::as_array_mut) {
        rs.iter_mut().for_each(hide_recipe_macros);
    }
    if let Value::Object(m) = &mut v {
        m.insert("locked".into(), locked(macros));
    }
    v
}

pub fn substitute(o: &SubstituteOption, macros: bool) -> Value {
    let mut v = to_value(o);
    if !macros && let Value::Object(m) = &mut v {
        for k in ["per_serving_after", "calories_change_per_serving", "protein_change_per_serving"] {
            m.insert(k.into(), Value::Null);
        }
    }
    v
}

/// `{plan, preferences, request, created_at, updated_at}` for `/api/plans/latest` and `/api/plans/{id}`.
pub fn stored_plan(p: &crate::store::StoredPlan, macros: bool) -> Value {
    let body = &p.body;
    let mut out = Map::new();
    out.insert("plan".into(), week(&body.plan, macros));
    out.insert("preferences".into(), to_value(&body.preferences));
    out.insert("request".into(), body.request.clone().map(Value::String).unwrap_or(Value::Null));
    out.insert("created_at".into(), to_value(&p.created_at));
    out.insert("updated_at".into(), to_value(&p.updated_at));
    Value::Object(out)
}
