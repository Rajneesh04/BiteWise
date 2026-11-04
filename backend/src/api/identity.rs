//! Who is calling: a member/admin (`x-bitewise-user`), a guest
//! (`x-bitewise-guest`), or an anonymous client keyed by its hashed IP.
//!
//! The headers are set by the Next.js proxy and trusted only on requests that
//! carry the valid internal key, or when no key is configured (local dev).
//! The guard middleware rejects everything else on `/api/*` before this runs.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv6Addr};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use axum::http::HeaderMap;
use base64::Engine;
use chrono::Utc;
use serde_json::json;
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::entitlements::{EntitlementSettings, Tier};
use crate::store::{NewEvent, Store, StoreError, UserClaims};

pub const USER_HEADER: &str = "x-bitewise-user";
pub const GUEST_HEADER: &str = "x-bitewise-guest";

/// Profile and `last_seen_at` writes happen at most this often per subject.
pub const TOUCH_EVERY: Duration = Duration::from_secs(3600);
const CACHE_MAX: usize = 100_000;

#[derive(Debug, Clone, PartialEq)]
pub struct CallerUser {
    pub id: Uuid,
    pub claims: UserClaims,
}

/// The resolved caller, stored in request extensions by the guard.
#[derive(Debug, Clone, PartialEq)]
pub struct Caller {
    pub tier: Tier,
    pub user: Option<CallerUser>,
    /// The user row was created while resolving this request.
    pub user_created: bool,
    pub guest: Option<Uuid>,
    /// SHA-256 of salt and client IP (hex); IPv6 by its /64 ([`ip_key`]).
    pub ip_hash: String,
    /// The IP came from the trusted proxy header (`x-bitewise-client-ip`),
    /// not the TCP peer. Only then is it a real visitor IP: without it every
    /// visitor looks like the proxy, so per-IP guest limits are skipped.
    pub ip_trusted: bool,
}

impl Caller {
    /// Quota subject: `user:<id>`, `guest:<uuid>` or `ip:<hash>`.
    pub fn subject(&self) -> String {
        match (&self.user, self.guest) {
            (Some(u), _) => format!("user:{}", u.id),
            (None, Some(g)) => format!("guest:{g}"),
            (None, None) => format!("ip:{}", self.ip_hash),
        }
    }

    pub fn user_id(&self) -> Option<Uuid> {
        self.user.as_ref().map(|u| u.id)
    }

    pub fn event(&self, name: &str, props: serde_json::Value) -> NewEvent {
        NewEvent { ts: Utc::now(), name: name.into(), user_id: self.user_id(), guest_id: self.guest, props }
    }
}

/// What an IP is keyed by: an IPv4 address as is, an IPv6 address by its
/// /64 prefix (one household or device usually holds a whole /64), an
/// IPv4-mapped IPv6 address as its IPv4 address. Anything unparsable as is.
pub fn ip_key(ip: &str) -> String {
    let raw = ip.trim();
    let bare = raw.strip_prefix('[').and_then(|r| r.strip_suffix(']')).unwrap_or(raw);
    match bare.parse::<IpAddr>() {
        Ok(IpAddr::V4(v4)) => v4.to_string(),
        Ok(IpAddr::V6(v6)) => match v6.to_ipv4_mapped() {
            Some(v4) => v4.to_string(),
            None => {
                let s = v6.segments();
                format!("{}/64", Ipv6Addr::new(s[0], s[1], s[2], s[3], 0, 0, 0, 0))
            }
        },
        Err(_) => raw.to_string(),
    }
}

/// SHA-256 of salt and [`ip_key`] (hex).
pub fn hash_ip(salt: &str, ip: &str) -> String {
    let mut h = Sha256::new();
    h.update(salt.as_bytes());
    h.update(b"\n");
    h.update(ip_key(ip).as_bytes());
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// `base64url(JSON {sub,email,name,picture})`, as the proxy sends it (tests, tools).
pub fn user_header(sub: &str, email: &str) -> String {
    let claims = json!({"sub": sub, "email": email, "name": "Test Person", "picture": null});
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(claims.to_string())
}

/// Subjects issued by the frontend's dev sign-in route (`/api/auth/dev`).
pub const DEV_SUB_PREFIX: &str = "dev:";

/// Parse `x-bitewise-user`; `None` when absent or malformed, and for dev
/// sign-in subjects (`dev:*`) unless `dev_login` (`BITEWISE_DEV_LOGIN=1` on
/// the backend) is on, so a frontend misconfigured with dev login can't mint
/// accounts on a production backend.
pub fn parse_user(headers: &HeaderMap, dev_login: bool) -> Option<UserClaims> {
    let raw = headers.get(USER_HEADER)?.to_str().ok()?.trim();
    if raw.is_empty() || raw.len() > 4096 {
        return None;
    }
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(raw.trim_end_matches('=')).ok()?;
    let mut c: UserClaims = match serde_json::from_slice(&bytes) {
        Ok(c) => c,
        Err(e) => {
            tracing::warn!(error = %e, "ignoring malformed user header");
            return None;
        }
    };
    c.sub = c.sub.trim().chars().take(200).collect();
    c.email = c.email.trim().chars().take(320).collect();
    c.name = c.name.map(|n| n.trim().chars().take(200).collect()).filter(|n: &String| !n.is_empty());
    c.picture = c.picture.map(|p| p.trim().chars().take(1000).collect()).filter(|p: &String| !p.is_empty());
    if c.sub.is_empty() || c.email.is_empty() {
        return None;
    }
    if !dev_login && c.sub.starts_with(DEV_SUB_PREFIX) {
        tracing::warn!("ignoring a dev sign-in user (BITEWISE_DEV_LOGIN is off on the backend); treating the caller as a guest");
        return None;
    }
    Some(c)
}

pub fn parse_guest(headers: &HeaderMap) -> Option<Uuid> {
    headers.get(GUEST_HEADER)?.to_str().ok().and_then(|v| Uuid::parse_str(v.trim()).ok())
}

/// Recently written guests and users, so most requests don't write.
#[derive(Default)]
pub struct IdentityCache {
    guests: Mutex<HashMap<Uuid, Instant>>,
    users: Mutex<HashMap<String, (Uuid, Instant)>>,
}

impl IdentityCache {
    /// True when the guest should be written now (unseen or stale); records the write.
    fn guest_due(&self, id: Uuid) -> bool {
        let now = Instant::now();
        let mut m = self.guests.lock().unwrap_or_else(|e| e.into_inner());
        if m.len() > CACHE_MAX {
            m.clear();
        }
        match m.get(&id) {
            Some(t) if now.duration_since(*t) < TOUCH_EVERY => false,
            _ => {
                m.insert(id, now);
                true
            }
        }
    }

    fn forget_guest(&self, id: Uuid) {
        self.guests.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
    }

    fn user_fresh(&self, sub: &str) -> Option<Uuid> {
        let m = self.users.lock().unwrap_or_else(|e| e.into_inner());
        m.get(sub).filter(|(_, t)| t.elapsed() < TOUCH_EVERY).map(|(id, _)| *id)
    }

    fn remember_user(&self, sub: &str, id: Uuid) {
        let mut m = self.users.lock().unwrap_or_else(|e| e.into_inner());
        if m.len() > CACHE_MAX {
            m.clear();
        }
        m.insert(sub.to_string(), (id, Instant::now()));
    }
}

pub struct Resolver<'a> {
    pub store: &'a dyn Store,
    pub cache: &'a IdentityCache,
    pub ent: &'a EntitlementSettings,
    pub salt: &'a str,
    /// `BITEWISE_DEV_LOGIN=1`: accept `dev:*` user subjects.
    pub dev_login: bool,
}

impl Resolver<'_> {
    /// Resolve the caller from trusted headers and the client IP.
    /// `ip_trusted`: `ip` came from the proxy header, not the TCP peer.
    /// `refresh_user` forces a profile write (sign-in).
    pub async fn resolve(&self, headers: &HeaderMap, ip: &str, ip_trusted: bool, refresh_user: bool) -> Result<Caller, StoreError> {
        let now = Utc::now();
        let guest = parse_guest(headers);
        let claims = parse_user(headers, self.dev_login);
        let mut user = None;
        let mut user_created = false;
        if let Some(c) = claims {
            let cached = if refresh_user { None } else { self.cache.user_fresh(&c.sub) };
            let id = match cached {
                Some(id) => id,
                None => {
                    let (id, created) = self.store.upsert_user(&c, now).await?;
                    self.cache.remember_user(&c.sub, id);
                    user_created = created;
                    id
                }
            };
            user = Some(CallerUser { id, claims: c });
        }
        let tier = match &user {
            Some(u) if self.ent.is_admin(&u.claims.email) => Tier::Admin,
            Some(_) => Tier::Member,
            None => Tier::Guest,
        };
        let caller = Caller { tier, user, user_created, guest, ip_hash: hash_ip(self.salt, ip), ip_trusted };
        if let Some(g) = guest
            && self.cache.guest_due(g)
        {
            match self.store.upsert_guest(g, now).await {
                Ok(true) => {
                    if let Err(e) = self.store.record_event(caller.event("guest_first_seen", json!({}))).await {
                        tracing::warn!(error = %e, "could not record event");
                    }
                }
                Ok(false) => {}
                Err(e) => {
                    self.cache.forget_guest(g);
                    return Err(e);
                }
            }
        }
        // A user first seen outside sign-in still counts as a sign-up.
        if caller.user_created
            && !refresh_user
            && let Err(e) = self.store.record_event(caller.event("sign_up", json!({}))).await
        {
            tracing::warn!(error = %e, "could not record event");
        }
        Ok(caller)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ipv6_is_keyed_by_its_64_and_ipv4_by_the_full_address() {
        assert_eq!(ip_key("203.0.113.7"), "203.0.113.7");
        assert_eq!(ip_key("2001:db8:1:2:aaaa:bbbb:cccc:dddd"), "2001:db8:1:2::/64");
        assert_eq!(ip_key("[2001:DB8:1:2::99]"), "2001:db8:1:2::/64");
        assert_eq!(ip_key("::ffff:198.51.100.4"), "198.51.100.4");
        assert_eq!(ip_key("unknown"), "unknown");
        let salt = "s";
        assert_eq!(hash_ip(salt, "2001:db8:1:2::1"), hash_ip(salt, "2001:db8:1:2:ffff::9"), "same /64");
        assert_ne!(hash_ip(salt, "2001:db8:1:2::1"), hash_ip(salt, "2001:db8:1:3::1"), "other /64");
        assert_ne!(hash_ip(salt, "203.0.113.7"), hash_ip(salt, "203.0.113.8"), "IPv4 keeps every address");
    }

    fn with_user(sub: &str) -> HeaderMap {
        let mut h = HeaderMap::new();
        h.insert(USER_HEADER, user_header(sub, "a@example.com").parse().unwrap());
        h
    }

    #[test]
    fn dev_subjects_need_dev_login_on_the_backend() {
        assert!(parse_user(&with_user("dev:a@example.com"), false).is_none());
        assert_eq!(parse_user(&with_user("dev:a@example.com"), true).unwrap().sub, "dev:a@example.com");
        assert_eq!(parse_user(&with_user("google-123"), false).unwrap().sub, "google-123");
    }
}
