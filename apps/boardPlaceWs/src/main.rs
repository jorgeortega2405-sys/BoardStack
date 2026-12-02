mod auth;
mod config;
mod palette;
mod quota;
mod ws;

use crate::config::AppConfig;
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
use std::sync::Arc;
use tokio::sync::RwLock;
use tracing_subscriber::EnvFilter;

async fn health_handler() -> impl IntoResponse {
    (
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "service": "board-place-ws",
            "status": "ok"
        })),
    )
}

async fn ready_handler(State(state): State<AppState>) -> impl IntoResponse {
    let db_ok = sqlx::query("SELECT 1").execute(&state.db).await.is_ok();
    let redis_ok = match state.redis.get_multiplexed_async_connection().await {
        Ok(mut conn) => redis::cmd("PING")
            .query_async::<String>(&mut conn)
            .await
            .map(|res| res.eq_ignore_ascii_case("PONG"))
            .unwrap_or(false),
        Err(_) => false,
    };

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
            "ok": all_ok,
            "service": "board-place-ws",
            "status": if all_ok { "ready" } else { "degraded" }
        })),
    )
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
        .max_connections(20)
        .connect_with(connect_options)
        .await
        .expect("Failed to connect to MySQL database.");

    let redis_client =
        redis::Client::open(cfg.redis_url()).expect("Failed to initialize Redis client.");

    let addr_str = format!("{}:{}", cfg.host, cfg.port);
    let addr: SocketAddr = addr_str
        .parse()
        .expect("Invalid bind address configured for Place WebSocket server.");

    let state = AppState {
        config: cfg,
        db: db_pool,
        redis: redis_client,
        rooms: Arc::new(RwLock::new(HashMap::new())),
    };

    let app = Router::new()
        .route("/health", get(health_handler))
        .route("/ready", get(ready_handler))
        .route("/ws/:canvas_uuid", get(ws_handler))
        .with_state(state);

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("Failed to bind TCP listener for Place WebSocket server.");

    tracing::info!("BoardStack Place WebSocket server listening on {addr}");

    axum::serve(listener, app)
        .await
        .expect("Place WebSocket server terminated unexpectedly.");
}
