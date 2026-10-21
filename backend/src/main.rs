use std::net::SocketAddr;
use std::sync::Arc;

use axum::http::{header, HeaderValue, Method};
use bitewise_backend::ai::config::{build_generator, AiSettings};
use bitewise_backend::api::{router, AppState};
use bitewise_backend::nutrition::{NutritionSource, StaticNutritionDb};
use bitewise_backend::recipes::MenuService;
use tower_http::cors::CorsLayer;
use tower_http::trace::TraceLayer;
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    // Load backend/.env, then the repository root .env, without overriding real env vars.
    let _ = dotenvy::from_filename(".env");
    let _ = dotenvy::from_filename("../.env");
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| "bitewise_backend=info,tower_http=info".into()))
        .init();

    let db: Arc<dyn NutritionSource> = Arc::new(StaticNutritionDb::builtin());
    let settings = AiSettings::from_env()?;
    let built = build_generator(&settings, db.clone())?;
    let source = built.generator.source();
    match &built.demo_reason {
        Some(reason) => tracing::warn!(%reason, "DEMO MODE: serving deterministic sample recipes"),
        None => tracing::info!(provider = %source.provider, model = %source.model, "live model configured"),
    }

    let service = Arc::new(MenuService::new(built.generator, db));
    let state = AppState { service, demo_reason: built.demo_reason };

    let origin_var = std::env::var("BITEWISE_CORS_ORIGIN")
        .or_else(|_| std::env::var("MENUGOBLIN_CORS_ORIGIN"))
        .unwrap_or_else(|_| "*".into());
    let cors = if origin_var == "*" {
        CorsLayer::new()
            .allow_origin(tower_http::cors::Any)
            .allow_methods([Method::GET, Method::POST])
            .allow_headers([header::CONTENT_TYPE, header::AUTHORIZATION])
    } else {
        let origins: Vec<HeaderValue> = origin_var
            .split(',')
            .filter_map(|s| s.trim().parse::<HeaderValue>().ok())
            .collect();
        if origins.is_empty() {
            CorsLayer::new()
                .allow_origin(tower_http::cors::Any)
                .allow_methods([Method::GET, Method::POST])
                .allow_headers([header::CONTENT_TYPE, header::AUTHORIZATION])
        } else {
            CorsLayer::new()
                .allow_origin(origins)
                .allow_methods([Method::GET, Method::POST])
                .allow_headers([header::CONTENT_TYPE, header::AUTHORIZATION])
        }
    };

    let app = router(state).layer(cors).layer(TraceLayer::new_for_http());
    let bind_default = match std::env::var("PORT") {
        Ok(port) => format!("0.0.0.0:{port}"),
        Err(_) => "127.0.0.1:8080".to_string(),
    };
    let addr_str = std::env::var("BITEWISE_BIND")
        .or_else(|_| std::env::var("MENUGOBLIN_BIND"))
        .unwrap_or(bind_default);
    let addr: SocketAddr = addr_str.parse()?;
    tracing::info!(%addr, "BiteWise backend listening");
    let listener = tokio::net::TcpListener::bind(addr).await?;
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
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
