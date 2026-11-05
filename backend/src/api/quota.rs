//! Quota reservations and feature checks for handlers.
//!
//! Reserve before work, release on failure: [`Reservation`] is released
//! explicitly on every error path, and on drop as a fallback (cancellation).

use std::sync::Arc;

use axum::http::StatusCode;
use chrono::{Duration, Utc};
use serde_json::{json, Value};

use super::identity::Caller;
use super::{ApiError, AppState};
use crate::entitlements::{window_start, Feature, QuotaKind, QuotaRule, QuotaStatus, Tier, Window, ROLLING};
use crate::store::{ReserveError, ReserveSpec, Store};

/// Reserved quota units. Call [`Reservation::commit`] on success or
/// [`Reservation::release`] on failure; dropping it releases.
pub struct Reservation {
    store: Arc<dyn Store>,
    ids: Vec<i64>,
    armed: bool,
}

impl Reservation {
    pub async fn commit(mut self, plan_id: Option<&str>) {
        self.armed = false;
        if let Err(e) = self.store.complete(&self.ids, plan_id).await {
            tracing::error!(error = %e, "could not complete quota reservation");
        }
    }

    pub async fn release(mut self) {
        self.armed = false;
        if let Err(e) = self.store.release(&self.ids).await {
            tracing::error!(error = %e, "could not release quota reservation");
        }
    }
}

impl Drop for Reservation {
    fn drop(&mut self) {
        if !self.armed || self.ids.is_empty() {
            return;
        }
        let store = self.store.clone();
        let ids = std::mem::take(&mut self.ids);
        match tokio::runtime::Handle::try_current() {
            Ok(h) => {
                h.spawn(async move {
                    if let Err(e) = store.release(&ids).await {
                        tracing::error!(error = %e, "could not release dropped quota reservation");
                    }
                });
            }
            Err(_) => tracing::warn!("quota reservation dropped outside a runtime; it expires on its own"),
        }
    }
}

pub fn unavailable() -> ApiError {
    ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "unavailable", "MenuGoblin is having trouble right now. Please try again in a minute.")
}

impl AppState {
    /// Record a product event; failures are logged, never surfaced.
    pub async fn event(&self, caller: &Caller, name: &str, props: Value) {
        if let Err(e) = self.store.record_event(caller.event(name, props)).await {
            tracing::warn!(error = %e, event = name, "could not record event");
        }
    }

    pub fn features(&self, caller: &Caller) -> crate::entitlements::Features {
        self.ent.tier(caller.tier).features
    }

    /// 403 `sign_in_required` with `error.feature` unless the caller's tier allows `f`.
    pub async fn require(&self, caller: &Caller, f: Feature) -> Result<(), ApiError> {
        if self.features(caller).allows(f) {
            return Ok(());
        }
        Err(self.locked(caller, f).await)
    }

    pub async fn locked(&self, caller: &Caller, f: Feature) -> ApiError {
        self.event(caller, "feature_locked", json!({"feature": f.as_str(), "tier": caller.tier.as_str()})).await;
        ApiError::new(StatusCode::FORBIDDEN, "sign_in_required", "Sign in with Google (it's free) to use this.").with_feature(f.as_str())
    }

    /// Meals per day within `features.max_slots`.
    pub async fn require_slots(&self, caller: &Caller, slots: usize) -> Result<(), ApiError> {
        if slots <= self.features(caller).max_slots {
            return Ok(());
        }
        Err(self.locked(caller, Feature::MaxSlots).await)
    }

    /// Reserve one unit of `kind` (plus the per-IP guest week limit).
    pub async fn reserve(&self, caller: &Caller, kind: QuotaKind) -> Result<Reservation, ApiError> {
        let now = Utc::now();
        let rule = self.ent.tier(caller.tier).quota(kind);
        let mut specs = vec![ReserveSpec { subject: caller.subject(), kind, limit: rule.limit, since: window_start(rule.window, now) }];
        let ip_rule = QuotaRule { kind, limit: Some(self.ent.guest_weeks_per_ip), window: Window::Rolling30d };
        // Only with a real visitor IP from the proxy: the TCP-peer fallback is
        // the proxy itself for everyone, which would make this one shared limit.
        if kind == QuotaKind::Week && caller.tier == Tier::Guest && self.ent.guest_weeks_per_ip > 0 && caller.ip_trusted {
            specs.push(ReserveSpec {
                subject: format!("ipweek:{}", caller.ip_hash),
                kind,
                limit: ip_rule.limit,
                since: Some(now - Duration::days(ROLLING)),
            });
        }
        match self.store.reserve(&specs, now).await {
            Ok(ids) => Ok(Reservation { store: self.store.clone(), ids, armed: true }),
            Err(ReserveError::Exceeded { index, used, oldest }) => {
                let by_ip = index > 0;
                let status = QuotaStatus::new(if by_ip { ip_rule } else { rule }, used, now, oldest);
                self.event(caller, "quota_hit", json!({"kind": kind.as_str(), "tier": caller.tier.as_str()})).await;
                let e = if caller.tier == Tier::Guest {
                    let msg = if by_ip { "Sign in with Google (it's free) to plan more weeks.".to_string() } else { status.sign_in_message() };
                    ApiError::new(StatusCode::FORBIDDEN, "sign_in_required", msg)
                } else {
                    ApiError::new(StatusCode::TOO_MANY_REQUESTS, "quota_exceeded", status.exceeded_message())
                };
                Err(e.with_quota(status.error_json()))
            }
            Err(ReserveError::Store(e)) => {
                tracing::error!(error = %e, "quota reservation failed");
                Err(unavailable())
            }
        }
    }

    /// Every quota of the caller, for `/api/me`.
    pub async fn quotas(&self, caller: &Caller) -> Result<Vec<QuotaStatus>, ApiError> {
        let now = Utc::now();
        let cfg = self.ent.tier(caller.tier);
        let subject = caller.subject();
        let mut out = Vec::new();
        for rule in cfg.quotas {
            let (used, oldest) = self.store.usage(&subject, rule.kind, window_start(rule.window, now), now).await.map_err(|e| {
                tracing::error!(error = %e, "usage lookup failed");
                unavailable()
            })?;
            out.push(QuotaStatus::new(rule, used, now, oldest));
        }
        Ok(out)
    }

    /// The `Me` document.
    pub async fn me(&self, caller: &Caller) -> Result<Value, ApiError> {
        let quotas = self.quotas(caller).await?;
        let user = caller.user.as_ref().map(|u| json!({"email": u.claims.email, "name": u.claims.name, "picture": u.claims.picture}));
        Ok(json!({
            "user": user,
            "tier": caller.tier,
            "features": self.features(caller),
            "quotas": quotas,
        }))
    }
}
