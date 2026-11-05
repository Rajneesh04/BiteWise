use std::net::SocketAddr;
use std::sync::Arc;

use axum::body::Body;
use axum::http::{header, HeaderValue, Method, Request};
use bitewise_backend::ai::config::{build_generator, AiSettings};
use bitewise_backend::api::guard::{Guard, LaunchSettings};
use bitewise_backend::api::{router, AppState};
use bitewise_backend::entitlements::EntitlementSettings;
use bitewise_backend::nutrition::{NutritionSource, StaticNutritionDb};
use bitewise_backend::recipes::catalog::Catalog;
use bitewise_backend::recipes::MenuService;
use tower_http::cors::{AllowOrigin, CorsLayer};
use tower_http::request_id::{MakeRequestUuid, PropagateRequestIdLayer, SetRequestIdLayer};
use tower_http::trace::TraceLayer;
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    // Load backend/.env, then the repository root .env, without overriding real env vars.
    let _ = dotenvy::from_filename(".env");
    let _ = dotenvy::from_filename("../.env");
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| "bitewise_backend=info,tower_http=info".into());
    if std::env::var("BITEWISE_LOG_FORMAT").is_ok_and(|v| v.eq_ignore_ascii_case("json")) {
        tracing_subscriber::fmt().json().with_current_span(true).with_env_filter(filter).init();
    } else {
        tracing_subscriber::fmt().with_env_filter(filter).init();
    }

    let db: Arc<dyn NutritionSource> = Arc::new(StaticNutritionDb::builtin());
    let settings = AiSettings::from_env()?;
    let launch = LaunchSettings::from_env()?;
    let built = build_generator(&settings, db.clone())?;
    let source = built.generator.source();
    match &built.demo_reason {
        Some(reason) => tracing::warn!(%reason, "DEMO MODE: serving deterministic sample recipes"),
        None => tracing::info!(provider = %source.provider, model = %source.model, prompt = %settings.prompt_version, "live model configured"),
    }
    if launch.internal_key.is_none() {
        tracing::warn!("BITEWISE_INTERNAL_KEY is not set: the API accepts requests from anyone who can reach it");
    }
    tracing::info!(
        week_per_hour = launch.rate_week_per_hour,
        ai_per_hour = launch.rate_ai_per_hour,
        daily_token_budget = launch.daily_token_budget,
        week_deadline_secs = launch.week_deadline.as_secs(),
        max_inflight_llm = settings.max_inflight,
        "limits"
    );

    let entitlements = EntitlementSettings::from_env()?;
    if launch.dev_login {
        tracing::warn!("BITEWISE_DEV_LOGIN=1: anyone can sign in as any email through the frontend. Never enable this in production");
    }
    if launch.ip_salt.is_none() {
        tracing::warn!("BITEWISE_IP_SALT is not set: client IP hashes use the internal key (or a fixed dev salt)");
    }
    tracing::info!(guest_weeks_per_ip = entitlements.guest_weeks_per_ip, admins = entitlements.admin_emails.len(), "entitlements");
    let store = bitewise_backend::store::from_env().await?;
    // Retention periods promised on the privacy page; once now, then daily.
    bitewise_backend::store::spawn_retention(store.clone());

    let catalog = Arc::new(Catalog::builtin());
    tracing::info!(dishes = catalog.len(), "dish catalog loaded");
    let service = Arc::new(MenuService::new(built.generator, db).with_catalog(catalog));
    let state =
        AppState::new(service, built.demo_reason).with_guard(Guard::new(launch, built.usage)).with_store(store).with_entitlements(entitlements);

    let mut app = router(state)
        .layer(PropagateRequestIdLayer::x_request_id())
        .layer(TraceLayer::new_for_http().make_span_with(|req: &Request<Body>| {
            let id = req.headers().get("x-request-id").and_then(|v| v.to_str().ok()).unwrap_or("-");
            tracing::info_span!("http", method = %req.method(), path = %req.uri().path(), request_id = %id)
        }))
        .layer(SetRequestIdLayer::x_request_id(MakeRequestUuid));
    // The browser talks to the Next.js origin, which proxies /api server-side,
    // so CORS is off unless an origin list is configured.
    if let Some(cors) = cors_layer() {
        app = app.layer(cors);
    }

    let bind_default = match std::env::var("PORT") {
        Ok(port) => format!("0.0.0.0:{port}"),
        Err(_) => "127.0.0.1:8080".to_string(),
    };
    let addr: SocketAddr = std::env::var("BITEWISE_BIND").unwrap_or(bind_default).parse()?;
    tracing::info!(%addr, "MenuGoblin backend listening");
    let listener = tokio::net::TcpListener::bind(addr).await?;
    axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>()).with_graceful_shutdown(shutdown_signal()).await?;
    Ok(())
}

/// `BITEWISE_CORS_ORIGIN`: unset = no CORS headers; `*` = any origin; otherwise a comma-separated list.
fn cors_layer() -> Option<CorsLayer> {
    let value = std::env::var("BITEWISE_CORS_ORIGIN").ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty())?;
    let origin = if value == "*" {
        AllowOrigin::any()
    } else {
        let list: Vec<HeaderValue> = value.split(',').filter_map(|s| s.trim().parse().ok()).collect();
        if list.is_empty() {
            tracing::warn!(%value, "BITEWISE_CORS_ORIGIN has no valid origins; CORS disabled");
            return None;
        }
        AllowOrigin::list(list)
    };
    Some(CorsLayer::new().allow_origin(origin).allow_methods([Method::GET, Method::POST]).allow_headers([header::CONTENT_TYPE]))
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut stream) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            stream.recv().await;
        } else {
            std::future::pending::<()>().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
    tracing::info!("Shutdown signal received, draining connections...");
}
