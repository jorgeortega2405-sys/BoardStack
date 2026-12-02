use crate::auth::{current_epoch_seconds, verify_place_token, AuthenticatedSession};
use crate::cluster::publish_cluster_frame;
use crate::config::AppConfig;
use crate::palette::{normalize_palette_color, PALETTE_COLORS};
use crate::persistence::{PendingPixelWrite, PersistenceHandle};
use crate::quota::{
    consume_charges_redis, current_epoch_ms, get_quota_redis, FREE_MAX_CHARGES, FREE_RECHARGE_MS,
    QuotaSnapshot,
};
use axum::extract::ws::{Message, WebSocket};
use axum::extract::{Path, Query, State, WebSocketUpgrade};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use sqlx::mysql::MySqlPool;
use sqlx::Row;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{broadcast, mpsc, Mutex, RwLock};

const CANVAS_META_TTL_SECS: u64 = 5;

#[derive(Clone)]
pub struct AppState {
    pub active_connections: Arc<AtomicUsize>,
    pub canvas_meta_cache: Arc<RwLock<HashMap<String, CachedCanvasMeta>>>,
    pub config: AppConfig,
    pub db: MySqlPool,
    pub persistence: PersistenceHandle,
    pub redis: redis::aio::ConnectionManager,
    pub rooms: Arc<RwLock<HashMap<String, Arc<RoomState>>>>,
    pub total_frames_broadcast: Arc<AtomicU64>,
}

pub struct RoomState {
    pub broadcaster_started: std::sync::atomic::AtomicBool,
    pub online: AtomicUsize,
    pub pending: Mutex<Vec<IncomingPixel>>,
    pub tx: broadcast::Sender<Arc<String>>,
}

#[derive(Clone)]
pub struct CachedCanvasMeta {
    pub fetched_at: Instant,
    pub meta: Option<CanvasMeta>,
}

#[derive(Deserialize)]
pub struct WsQuery {
    pub token: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ClientWsMessage {
    Ping,
    SyncQuota,
    PlaceBatch { pixels: Vec<IncomingPixel> },
}

#[derive(Clone, Deserialize, Serialize)]
pub struct IncomingPixel {
    pub color: String,
    pub x: u32,
    pub y: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct InitMessage {
    authenticated: bool,
    canvas_uuid: String,
    is_closed: bool,
    palette: [&'static str; 12],
    quota: QuotaSnapshot,
    #[serde(rename = "type")]
    msg_type: &'static str,
}

#[derive(Serialize)]
struct ErrorMessage {
    code: &'static str,
    message: String,
    #[serde(rename = "type")]
    msg_type: &'static str,
}

#[derive(Serialize)]
struct PlaceAckMessage {
    count: usize,
    #[serde(rename = "type")]
    msg_type: &'static str,
}

#[derive(Serialize)]
struct QuotaMessage {
    #[serde(flatten)]
    quota: QuotaSnapshot,
    #[serde(rename = "type")]
    msg_type: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PixelBatchBroadcast {
    canvas_uuid: String,
    pixels: Vec<IncomingPixel>,
    #[serde(rename = "type")]
    msg_type: &'static str,
}

#[derive(Clone)]
pub struct CanvasMeta {
    pub height: u32,
    pub id: i32,
    pub is_closed: bool,
    pub width: u32,
}

pub fn is_valid_uuid(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    if bytes.len() != 36 {
        return false;
    }
    for (idx, &b) in bytes.iter().enumerate() {
        if matches!(idx, 8 | 13 | 18 | 23) {
            if b != b'-' {
                return false;
            }
        } else if !b.is_ascii_hexdigit() {
            return false;
        }
    }
    true
}

async fn fetch_place_canvas_cached(
    state: &AppState,
    uuid: &str,
) -> Result<Option<CanvasMeta>, sqlx::Error> {
    {
        let cache = state.canvas_meta_cache.read().await;
        if let Some(entry) = cache.get(uuid) {
            if entry.fetched_at.elapsed().as_secs() < CANVAS_META_TTL_SECS {
                return Ok(entry.meta.clone());
            }
        }
    }

    let row = sqlx::query(
        "SELECT id, canvas_type, width, height, is_active, is_closed FROM canvases WHERE uuid = ? LIMIT 1",
    )
    .bind(uuid)
    .fetch_optional(&state.db)
    .await?;

    let resolved_meta = match row {
        Some(row) => {
            let canvas_type: String = row.try_get("canvas_type").unwrap_or_default();
            let is_active: i8 = row.try_get("is_active").unwrap_or(0);
            if !canvas_type.eq_ignore_ascii_case("place") || is_active == 0 {
                None
            } else {
                Some(CanvasMeta {
                    height: row.try_get("height")?,
                    id: row.try_get("id")?,
                    is_closed: row.try_get::<i8, _>("is_closed").unwrap_or(0) != 0,
                    width: row.try_get("width")?,
                })
            }
        }
        None => None,
    };

    {
        let mut cache = state.canvas_meta_cache.write().await;
        cache.insert(
            uuid.to_string(),
            CachedCanvasMeta {
                fetched_at: Instant::now(),
                meta: resolved_meta.clone(),
            },
        );
    }

    Ok(resolved_meta)
}

async fn get_or_create_room(state: &AppState, canvas_uuid: &str) -> Arc<RoomState> {
    {
        let guard = state.rooms.read().await;
        if let Some(room) = guard.get(canvas_uuid) {
            return Arc::clone(room);
        }
    }

    let mut guard = state.rooms.write().await;
    if let Some(room) = guard.get(canvas_uuid) {
        return Arc::clone(room);
    }
    let (tx, _rx) = broadcast::channel(1024);
    let room = Arc::new(RoomState {
        broadcaster_started: std::sync::atomic::AtomicBool::new(false),
        online: AtomicUsize::new(0),
        pending: Mutex::new(Vec::new()),
        tx,
    });
    guard.insert(canvas_uuid.to_string(), Arc::clone(&room));
    ensure_room_broadcaster(state, canvas_uuid.to_string(), Arc::clone(&room));
    room
}

fn ensure_room_broadcaster(state: &AppState, canvas_uuid: String, room: Arc<RoomState>) {
    if room
        .broadcaster_started
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }

    let interval_ms = state.config.broadcast_interval_ms;
    let redis_conn = state.redis.clone();
    let origin_node = state.config.node_id.clone();
    let frames_counter = Arc::clone(&state.total_frames_broadcast);

    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_millis(interval_ms));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

        loop {
            ticker.tick().await;

            let batch = {
                let mut guard = room.pending.lock().await;
                if guard.is_empty() {
                    if room.online.load(Ordering::Relaxed) == 0 {
                        room.broadcaster_started.store(false, Ordering::SeqCst);
                        break;
                    }
                    continue;
                }
                std::mem::take(&mut *guard)
            };

            let mut dedup: HashMap<(u32, u32), String> = HashMap::with_capacity(batch.len());
            let mut order: Vec<(u32, u32)> = Vec::with_capacity(batch.len());
            for px in batch {
                let key = (px.x, px.y);
                if !dedup.contains_key(&key) {
                    order.push(key);
                }
                dedup.insert(key, px.color);
            }

            let coalesced: Vec<IncomingPixel> = order
                .into_iter()
                .filter_map(|(x, y)| {
                    dedup
                        .remove(&(x, y))
                        .map(|color| IncomingPixel { color, x, y })
                })
                .collect();

            if coalesced.is_empty() {
                continue;
            }

            if let Ok(json_str) = serde_json::to_string(&PixelBatchBroadcast {
                canvas_uuid: canvas_uuid.clone(),
                msg_type: "pixel_batch",
                pixels: coalesced.clone(),
            }) {
                let _ = room.tx.send(Arc::new(json_str));
                frames_counter.fetch_add(1, Ordering::Relaxed);
            }

            publish_cluster_frame(&redis_conn, &canvas_uuid, &origin_node, &coalesced).await;
        }
    });
}

async fn cleanup_empty_room(
    rooms: &Arc<RwLock<HashMap<String, Arc<RoomState>>>>,
    canvas_uuid: &str,
    room: &Arc<RoomState>,
) {
    if room.online.load(Ordering::SeqCst) == 0 {
        let has_pending = {
            let guard = room.pending.lock().await;
            !guard.is_empty()
        };
        if !has_pending {
            let mut guard = rooms.write().await;
            if let Some(current) = guard.get(canvas_uuid) {
                if Arc::ptr_eq(current, room) && current.online.load(Ordering::SeqCst) == 0 {
                    guard.remove(canvas_uuid);
                }
            }
        }
    }
}

pub async fn ws_handler(
    Path(canvas_uuid): Path<String>,
    Query(query): Query<WsQuery>,
    State(state): State<AppState>,
    ws: WebSocketUpgrade,
) -> Response {
    let clean_uuid = canvas_uuid.trim().to_lowercase();
    if !is_valid_uuid(&clean_uuid) {
        return (StatusCode::BAD_REQUEST, "Invalid canvas UUID.").into_response();
    }

    let canvas_meta = match fetch_place_canvas_cached(&state, &clean_uuid).await {
        Ok(Some(meta)) => meta,
        Ok(None) => return (StatusCode::NOT_FOUND, "Place canvas not found.").into_response(),
        Err(err) => {
            tracing::error!("Failed querying place canvas metadata: {err}");
            return (StatusCode::INTERNAL_SERVER_ERROR, "Database query error.").into_response();
        }
    };

    let session: Option<AuthenticatedSession> = match query
        .token
        .as_deref()
        .map(str::trim)
        .filter(|t| !t.is_empty())
    {
        Some(raw_token) => match verify_place_token(
            raw_token,
            &clean_uuid,
            &state.config.session_secret,
            current_epoch_seconds(),
        ) {
            Ok(auth) => Some(auth),
            Err(reason) => {
                tracing::warn!("Rejected place WebSocket token for {clean_uuid}: {reason}");
                None
            }
        },
        None => None,
    };

    ws.on_upgrade(move |socket| {
        handle_socket(socket, state, clean_uuid, canvas_meta, session)
    })
}

async fn build_quota_for_session(
    state: &AppState,
    canvas_uuid: &str,
    session: Option<&AuthenticatedSession>,
) -> QuotaSnapshot {
    let Some(auth) = session else {
        return QuotaSnapshot {
            available: FREE_MAX_CHARGES,
            max: FREE_MAX_CHARGES,
            next_recharge_ms: 0,
            recharge_seconds: FREE_RECHARGE_MS / 1000,
        };
    };

    let now_ms = current_epoch_ms();
    let mut conn = state.redis.clone();
    match get_quota_redis(&mut conn, canvas_uuid, auth.user_id, now_ms, auth.is_pro).await {
        Ok(snapshot) => snapshot,
        Err(err) => {
            tracing::warn!("Redis unavailable while reading quota: {err}");
            QuotaSnapshot {
                available: if auth.is_pro { 15 } else { 5 },
                max: if auth.is_pro { 15 } else { 5 },
                next_recharge_ms: 0,
                recharge_seconds: if auth.is_pro { 15 } else { 45 },
            }
        }
    }
}

async fn handle_socket(
    socket: WebSocket,
    state: AppState,
    canvas_uuid: String,
    canvas_meta: CanvasMeta,
    session: Option<AuthenticatedSession>,
) {
    let room = get_or_create_room(&state, &canvas_uuid).await;
    room.online.fetch_add(1, Ordering::SeqCst);
    state.active_connections.fetch_add(1, Ordering::Relaxed);

    let mut broadcast_rx = room.tx.subscribe();
    let (mut ws_sender, mut ws_receiver) = socket.split();
    let (direct_tx, mut direct_rx) = mpsc::channel::<String>(64);

    let initial_quota = build_quota_for_session(&state, &canvas_uuid, session.as_ref()).await;
    let init_payload = serde_json::to_string(&InitMessage {
        authenticated: session.is_some(),
        canvas_uuid: canvas_uuid.clone(),
        is_closed: canvas_meta.is_closed,
        msg_type: "init",
        palette: PALETTE_COLORS,
        quota: initial_quota,
    })
    .unwrap_or_default();

    if ws_sender.send(Message::Text(init_payload)).await.is_err() {
        room.online.fetch_sub(1, Ordering::SeqCst);
        state.active_connections.fetch_sub(1, Ordering::Relaxed);
        cleanup_empty_room(&state.rooms, &canvas_uuid, &room).await;
        return;
    }

    let send_task = tokio::spawn(async move {
        loop {
            tokio::select! {
                Some(direct_msg) = direct_rx.recv() => {
                    if ws_sender.send(Message::Text(direct_msg)).await.is_err() {
                        break;
                    }
                }
                room_res = broadcast_rx.recv() => {
                    match room_res {
                        Ok(room_msg) => {
                            if ws_sender.send(Message::Text((*room_msg).clone())).await.is_err() {
                                break;
                            }
                        }
                        Err(broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(broadcast::error::RecvError::Closed) => break,
                    }
                }
            }
        }
    });

    while let Some(Ok(frame)) = ws_receiver.next().await {
        match frame {
            Message::Text(raw_text) => {
                let parsed = match serde_json::from_str::<ClientWsMessage>(&raw_text) {
                    Ok(msg) => msg,
                    Err(_) => {
                        let err_json = serde_json::to_string(&ErrorMessage {
                            code: "INVALID_MESSAGE",
                            message: "Malformed WebSocket message payload.".to_string(),
                            msg_type: "error",
                        })
                        .unwrap_or_default();
                        let _ = direct_tx.send(err_json).await;
                        continue;
                    }
                };

                match parsed {
                    ClientWsMessage::Ping => {
                        let _ = direct_tx.send("{\"type\":\"pong\"}".to_string()).await;
                    }
                    ClientWsMessage::SyncQuota => {
                        let quota =
                            build_quota_for_session(&state, &canvas_uuid, session.as_ref()).await;
                        let quota_json = serde_json::to_string(&QuotaMessage {
                            msg_type: "quota",
                            quota,
                        })
                        .unwrap_or_default();
                        let _ = direct_tx.send(quota_json).await;
                    }
                    ClientWsMessage::PlaceBatch { pixels } => {
                        let Some(ref auth) = session else {
                            let err_json = serde_json::to_string(&ErrorMessage {
                                code: "AUTH_REQUIRED",
                                message: "Authentication required to place pixels.".to_string(),
                                msg_type: "error",
                            })
                            .unwrap_or_default();
                            let _ = direct_tx.send(err_json).await;
                            continue;
                        };

                        let latest_meta = match fetch_place_canvas_cached(&state, &canvas_uuid).await {
                            Ok(Some(meta)) => meta,
                            _ => {
                                let err_json = serde_json::to_string(&ErrorMessage {
                                    code: "CANVAS_UNAVAILABLE",
                                    message: "Canvas is unavailable.".to_string(),
                                    msg_type: "error",
                                })
                                .unwrap_or_default();
                                let _ = direct_tx.send(err_json).await;
                                continue;
                            }
                        };

                        if latest_meta.is_closed {
                            let err_json = serde_json::to_string(&ErrorMessage {
                                code: "CANVAS_CLOSED",
                                message: "This canvas has been finalized.".to_string(),
                                msg_type: "error",
                            })
                            .unwrap_or_default();
                            let _ = direct_tx.send(err_json).await;
                            continue;
                        }

                        let mut deduped_map: HashMap<(u32, u32), &'static str> = HashMap::new();
                        let mut deduped_order: Vec<(u32, u32)> = Vec::new();
                        let mut validation_error: Option<(&'static str, &'static str)> = None;

                        for px in pixels {
                            if px.x >= latest_meta.width || px.y >= latest_meta.height {
                                validation_error = Some((
                                    "OUT_OF_BOUNDS",
                                    "Pixel coordinates are outside canvas bounds.",
                                ));
                                break;
                            }
                            let Some(norm_color) = normalize_palette_color(&px.color) else {
                                validation_error = Some((
                                    "INVALID_COLOR",
                                    "Pixel color must be one of the 12 allowed palette colors.",
                                ));
                                break;
                            };
                            let key = (px.x, px.y);
                            if !deduped_map.contains_key(&key) {
                                deduped_order.push(key);
                            }
                            deduped_map.insert(key, norm_color);
                        }

                        if let Some((code, msg)) = validation_error {
                            let err_json = serde_json::to_string(&ErrorMessage {
                                code,
                                message: msg.to_string(),
                                msg_type: "error",
                            })
                            .unwrap_or_default();
                            let _ = direct_tx.send(err_json).await;
                            continue;
                        }

                        if deduped_order.is_empty() {
                            let err_json = serde_json::to_string(&ErrorMessage {
                                code: "EMPTY_BATCH",
                                message: "At least one pixel is required.".to_string(),
                                msg_type: "error",
                            })
                            .unwrap_or_default();
                            let _ = direct_tx.send(err_json).await;
                            continue;
                        }

                        let max_allowed = if auth.is_pro { 15 } else { 5 };
                        if deduped_order.len() > max_allowed {
                            let err_json = serde_json::to_string(&ErrorMessage {
                                code: "BATCH_TOO_LARGE",
                                message: format!("Maximum batch size is {max_allowed} pixels."),
                                msg_type: "error",
                            })
                            .unwrap_or_default();
                            let _ = direct_tx.send(err_json).await;
                            continue;
                        }

                        let normalized_pixels: Vec<IncomingPixel> = deduped_order
                            .into_iter()
                            .filter_map(|(x, y)| {
                                deduped_map.get(&(x, y)).map(|&color| IncomingPixel {
                                    color: color.to_string(),
                                    x,
                                    y,
                                })
                            })
                            .collect();

                        let count = normalized_pixels.len() as u32;
                        let now_ms = current_epoch_ms();
                        let mut redis_conn = state.redis.clone();

                        let next_quota = match consume_charges_redis(
                            &mut redis_conn,
                            &canvas_uuid,
                            auth.user_id,
                            count,
                            now_ms,
                            auth.is_pro,
                        )
                        .await
                        {
                            Ok(Ok(quota)) => quota,
                            Ok(Err(current_quota)) => {
                                let quota_json = serde_json::to_string(&QuotaMessage {
                                    msg_type: "quota",
                                    quota: current_quota,
                                })
                                .unwrap_or_default();
                                let _ = direct_tx.send(quota_json).await;
                                let err_json = serde_json::to_string(&ErrorMessage {
                                    code: "INSUFFICIENT_CHARGES",
                                    message: "Not enough available pixel charges yet.".to_string(),
                                    msg_type: "error",
                                })
                                .unwrap_or_default();
                                let _ = direct_tx.send(err_json).await;
                                continue;
                            }
                            Err(err) => {
                                tracing::error!("Redis Lua quota script failed: {err}");
                                let err_json = serde_json::to_string(&ErrorMessage {
                                    code: "SERVICE_UNAVAILABLE",
                                    message: "Rate limiter storage is temporarily unavailable."
                                        .to_string(),
                                    msg_type: "error",
                                })
                                .unwrap_or_default();
                                let _ = direct_tx.send(err_json).await;
                                continue;
                            }
                        };

                        let pending_db_rows: Vec<PendingPixelWrite> = normalized_pixels
                            .iter()
                            .map(|px| PendingPixelWrite {
                                canvas_id: latest_meta.id,
                                canvas_uuid: canvas_uuid.clone(),
                                color: px.color.clone(),
                                user_id: auth.user_id,
                                x: px.x,
                                y: px.y,
                            })
                            .collect();

                        if let Err(err) = state.persistence.enqueue_pixels(pending_db_rows).await {
                            tracing::error!("Persistence queue saturation: {err}");
                            let err_json = serde_json::to_string(&ErrorMessage {
                                code: "SERVICE_UNAVAILABLE",
                                message: "Server write queue is saturated; please retry."
                                    .to_string(),
                                msg_type: "error",
                            })
                            .unwrap_or_default();
                            let _ = direct_tx.send(err_json).await;
                            continue;
                        }

                        {
                            ensure_room_broadcaster(&state, canvas_uuid.clone(), Arc::clone(&room));
                            let mut guard = room.pending.lock().await;
                            guard.extend(normalized_pixels.iter().cloned());
                        }

                        let ack_json = serde_json::to_string(&PlaceAckMessage {
                            count: normalized_pixels.len(),
                            msg_type: "place_ack",
                        })
                        .unwrap_or_default();
                        let _ = direct_tx.send(ack_json).await;

                        let quota_json = serde_json::to_string(&QuotaMessage {
                            msg_type: "quota",
                            quota: next_quota,
                        })
                        .unwrap_or_default();
                        let _ = direct_tx.send(quota_json).await;
                    }
                }
            }
            Message::Close(_) => break,
            _ => {}
        }
    }

    send_task.abort();
    room.online.fetch_sub(1, Ordering::SeqCst);
    state.active_connections.fetch_sub(1, Ordering::Relaxed);
    cleanup_empty_room(&state.rooms, &canvas_uuid, &room).await;
}
