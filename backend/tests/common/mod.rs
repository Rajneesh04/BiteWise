//! Shared helpers for the store and freemium tests.
//!
//! Every store-backed test runs against [`MemoryStore`] and, when
//! `BITEWISE_TEST_DATABASE_URL` is set, against a fresh Postgres database.
#![allow(dead_code)]

use std::sync::Arc;

use axum::body::Body;
use axum::http::{HeaderMap, Request, StatusCode};
use bitewise_backend::ai::demo::DemoGenerator;
use bitewise_backend::api::guard::{Guard, LaunchSettings};
use bitewise_backend::api::identity::user_header;
use bitewise_backend::api::{router, AppState};
use bitewise_backend::entitlements::EntitlementSettings;
use bitewise_backend::nutrition::{NutritionSource, StaticNutritionDb};
use bitewise_backend::recipes::MenuService;
use bitewise_backend::store::{MemoryStore, PgStore, Store};
use http_body_util::BodyExt;
use serde_json::Value;
use tower::ServiceExt;

pub const ADMIN_EMAIL: &str = "boss@example.com";

/// (label, store) pairs: memory always, Postgres when configured.
pub async fn stores() -> Vec<(&'static str, Arc<dyn Store>)> {
    let mut out: Vec<(&'static str, Arc<dyn Store>)> = vec![("memory", Arc::new(MemoryStore::default()))];
    if let Some(url) = std::env::var("BITEWISE_TEST_DATABASE_URL").ok().filter(|v| !v.trim().is_empty()) {
        let pg = PgStore::fresh_database(&url).await.expect("BITEWISE_TEST_DATABASE_URL must point at a Postgres server where CREATE DATABASE works");
        out.push(("postgres", Arc::new(pg)));
    }
    out
}

pub fn demo_service() -> Arc<MenuService> {
    let db: Arc<dyn NutritionSource> = Arc::new(StaticNutritionDb::builtin());
    Arc::new(MenuService::new(Arc::new(DemoGenerator::new(db.clone())), db))
}

pub fn entitlements() -> EntitlementSettings {
    EntitlementSettings { guest_weeks_per_ip: 0, ..Default::default() }.with_admins(ADMIN_EMAIL)
}

pub fn app(store: Arc<dyn Store>, ent: EntitlementSettings) -> axum::Router {
    app_with(store, ent, LaunchSettings::permissive(), demo_service())
}

pub fn app_with(store: Arc<dyn Store>, ent: EntitlementSettings, launch: LaunchSettings, service: Arc<MenuService>) -> axum::Router {
    router(AppState::new(service, Some("test".into())).with_guard(Guard::new(launch, None)).with_store(store).with_entitlements(ent))
}

/// Who a test request comes from. No internal key is configured in tests, so
/// the proxy headers are trusted.
#[derive(Clone, Debug)]
pub enum As {
    Nobody,
    Ip(&'static str),
    Guest(String),
    Member { sub: String, email: String, guest: Option<String> },
}

impl As {
    pub fn guest() -> Self {
        As::Guest(uuid::Uuid::new_v4().to_string())
    }
    pub fn member(email: &str) -> Self {
        As::Member { sub: format!("google:{email}"), email: email.into(), guest: None }
    }
    pub fn admin() -> Self {
        As::member(ADMIN_EMAIL)
    }
    pub fn headers(&self) -> Vec<(String, String)> {
        match self {
            As::Nobody => vec![],
            As::Ip(ip) => vec![("x-bitewise-client-ip".into(), ip.to_string())],
            As::Guest(g) => vec![("x-bitewise-guest".into(), g.clone())],
            As::Member { sub, email, guest } => {
                let mut h = vec![("x-bitewise-user".into(), user_header(sub, email))];
                if let Some(g) = guest {
                    h.push(("x-bitewise-guest".into(), g.clone()));
                }
                h
            }
        }
    }
}

pub struct Res {
    pub status: StatusCode,
    pub headers: HeaderMap,
    pub raw: Vec<u8>,
    pub json: Value,
}

pub async fn send(app: &axum::Router, who: &As, method: &str, path: &str, body: Option<Value>) -> Res {
    send_with(app, &who.headers(), method, path, body).await
}

pub async fn send_with(app: &axum::Router, headers: &[(String, String)], method: &str, path: &str, body: Option<Value>) -> Res {
    let mut b = Request::builder().method(method).uri(path).header("content-type", "application/json");
    for (k, v) in headers {
        b = b.header(k.as_str(), v.as_str());
    }
    let req = b.body(body.map(|v| Body::from(v.to_string())).unwrap_or_else(Body::empty)).unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let headers = res.headers().clone();
    let raw = res.into_body().collect().await.unwrap().to_bytes().to_vec();
    let json = serde_json::from_slice(&raw).unwrap_or(Value::Null);
    Res { status, headers, raw, json }
}

/// True when `key` appears anywhere in the JSON.
pub fn has_key(v: &Value, key: &str) -> bool {
    match v {
        Value::Object(m) => m.contains_key(key) || m.values().any(|x| has_key(x, key)),
        Value::Array(a) => a.iter().any(|x| has_key(x, key)),
        _ => false,
    }
}
