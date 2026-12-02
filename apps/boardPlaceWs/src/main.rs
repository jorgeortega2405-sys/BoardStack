mod auth;
mod cluster;
mod config;
mod palette;
mod persistence;
mod quota;
mod ws;

use crate::cluster::spawn_cluster_subscriber;
use crate::config::AppConfig;
use crate::persistence::PersistenceHandle;
use crate::ws::{ws_handler, AppState};
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json};
use axum::routing::get;
use axum::Router;
use serde_json::json;
use sqlx::mysql::{MySqlConnectOptions, MySqlPoolOptions, MySqlSslMode};
use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use tokio::sync::RwLock;
use tracing_subscriber::EnvFilter;

async fn health_handler(State(state): State<AppState>) -> impl IntoResponse {
    (
        StatusCode::OK,
        Json(json!({
            "nodeId": state.config.node_id,
            "ok": true,
            "service": "board-place-ws",
            "status": "ok"
        })),
    )
}

async fn ready_handler(State(state): State<AppState>) -> impl IntoResponse {
    let db_ok = sqlx::query("SELECT 1").execute(&state.db).await.is_ok();
    let mut redis_conn = state.redis.clone();
    let redis_ok = redis::cmd("PING")
        .query_async::<String>(&mut redis_conn)
        .await
        .map(|res| res.eq_ignore_ascii_case("PONG"))
        .unwrap_or(false);

    let all_ok = db_ok && redis_ok;
    let status = if all_ok {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };

    (
        status,
        Json(json!({
            "checks": {
                "database": db_ok,
                "redis": redis_ok
            },
            "nodeId": state.config.node_id,
            "ok": all_ok,
            "service": "board-place-ws",
            "status": if all_ok { "ready" } else { "degraded" }
        })),
    )
}

async fn metrics_handler(State(state): State<AppState>) -> impl IntoResponse {
    let active_rooms = state.rooms.read().await.len();
    (
        StatusCode::OK,
        Json(json!({
            "activeConnections": state.active_connections.load(Ordering::Relaxed),
            "activeRooms": active_rooms,
            "nodeId": state.config.node_id,
            "ok": true,
            "pendingDbPixels": state.persistence.pending_pixels(),
            "totalFramesBroadcast": state.total_frames_broadcast.load(Ordering::Relaxed),
            "totalPixelsAccepted": state.persistence.total_pixels_accepted(),
            "totalPixelsFlushed": state.persistence.total_pixels_flushed()
        })),
    )
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            sig.recv().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let cfg = AppConfig::from_env();
    let connect_options = MySqlConnectOptions::new()
        .host(&cfg.db_host)
        .port(cfg.db_port)
        .username(&cfg.db_user)
        .password(&cfg.db_password)
        .database(&cfg.db_name)
        .ssl_mode(MySqlSslMode::Preferred);

    let db_pool = MySqlPoolOptions::new()
        .max_connections(cfg.db_max_connections)
        .connect_with(connect_options)
        .await
        .expect("Failed to connect to MySQL database.");

    let redis_client =
        redis::Client::open(cfg.redis_url()).expect("Failed to initialize Redis client.");
    let redis_manager = redis::aio::ConnectionManager::new(redis_client.clone())
        .await
        .expect("Failed to establish Redis ConnectionManager.");

    let persistence = PersistenceHandle::spawn(
        db_pool.clone(),
        redis_manager.clone(),
        cfg.flush_interval_ms,
    );

    let rooms = Arc::new(RwLock::new(HashMap::new()));
    spawn_cluster_subscriber(
        redis_client,
        cfg.node_id.clone(),
        Arc::clone(&rooms),
    );

    let addr_str = format!("{}:{}", cfg.host, cfg.port);
    let addr: SocketAddr = addr_str
        .parse()
        .expect("Invalid bind address configured for Place WebSocket server.");

    let node_label = cfg.node_id.clone();
    let shutdown_persistence = persistence.clone();

    let state = AppState {
        active_connections: Arc::new(AtomicUsize::new(0)),
        canvas_meta_cache: Arc::new(RwLock::new(HashMap::new())),
        config: cfg,
        db: db_pool,
        persistence,
        redis: redis_manager,
        rooms,
        total_frames_broadcast: Arc::new(AtomicU64::new(0)),
    };

    let app = Router::new()
        .route("/health", get(health_handler))
        .route("/ready", get(ready_handler))
        .route("/metrics", get(metrics_handler))
        .route("/ws/:canvas_uuid", get(ws_handler))
        .with_state(state);

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("Failed to bind TCP listener for Place WebSocket server.");

    tracing::info!("BoardStack Place WebSocket node {node_label} listening on {addr}");

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .expect("Place WebSocket server terminated unexpectedly.");

    shutdown_persistence.shutdown().await;
    tracing::info!("BoardStack Place WebSocket node {node_label} flushed pending writes and shut down cleanly.");
}
