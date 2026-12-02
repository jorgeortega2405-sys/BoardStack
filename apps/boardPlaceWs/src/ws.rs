use crate::auth::{current_epoch_seconds, verify_place_token, AuthenticatedSession};
use crate::config::AppConfig;
use crate::palette::{normalize_palette_color, PALETTE_COLORS};
use crate::quota::{
    compute_quota_snapshot, consume_charges, current_epoch_ms, load_bucket_state,
    save_bucket_state, FREE_MAX_CHARGES, FREE_RECHARGE_MS, QuotaSnapshot,
};
use axum::extract::ws::{Message, WebSocket};
use axum::extract::{Path, Query, State, WebSocketUpgrade};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use futures_util::{SinkExt, StreamExt};
use redis::AsyncCommands;
use serde::{Deserialize, Serialize};
use sqlx::mysql::MySqlPool;
use sqlx::{QueryBuilder, Row};
use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use tokio::sync::{broadcast, RwLock};

#[derive(Clone)]
pub struct AppState {
    pub config: AppConfig,
    pub db: MySqlPool,
    pub redis: redis::Client,
    pub rooms: Arc<RwLock<HashMap<String, Arc<RoomState>>>>,
}

pub struct RoomState {
    pub online: AtomicUsize,
    pub tx: broadcast::Sender<String>,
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
    online_count: usize,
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
    user_id: u64,
}

#[derive(Serialize)]
struct OnlineCountBroadcast {
    count: usize,
    #[serde(rename = "type")]
    msg_type: &'static str,
}

#[derive(Clone)]
struct CanvasMeta {
    height: u32,
    id: i32,
    is_closed: bool,
    width: u32,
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

async fn fetch_place_canvas(db: &MySqlPool, uuid: &str) -> Result<Option<CanvasMeta>, sqlx::Error> {
    let row = sqlx::query(
        "SELECT id, canvas_type, width, height, is_active, is_closed FROM canvases WHERE uuid = ? LIMIT 1",
    )
    .bind(uuid)
    .fetch_optional(db)
    .await?;

    let Some(row) = row else {
        return Ok(None);
    };

    let canvas_type: String = row.try_get("canvas_type").unwrap_or_default();
    let is_active: i8 = row.try_get("is_active").unwrap_or(0);
    if !canvas_type.eq_ignore_ascii_case("place") || is_active == 0 {
        return Ok(None);
    }

    let id: i32 = row.try_get("id")?;
    let width: u32 = row.try_get("width")?;
    let height: u32 = row.try_get("height")?;
    let is_closed_num: i8 = row.try_get("is_closed").unwrap_or(0);

    Ok(Some(CanvasMeta {
        height,
        id,
        is_closed: is_closed_num != 0,
        width,
    }))
}

async fn get_or_create_room(
    rooms: &Arc<RwLock<HashMap<String, Arc<RoomState>>>>,
    canvas_uuid: &str,
) -> Arc<RoomState> {
    {
        let guard = rooms.read().await;
        if let Some(room) = guard.get(canvas_uuid) {
            return Arc::clone(room);
        }
    }

    let mut guard = rooms.write().await;
    if let Some(room) = guard.get(canvas_uuid) {
        return Arc::clone(room);
    }
    let (tx, _rx) = broadcast::channel(512);
    let room = Arc::new(RoomState {
        online: AtomicUsize::new(0),
        tx,
    });
    guard.insert(canvas_uuid.to_string(), Arc::clone(&room));
    room
}

async fn cleanup_empty_room(
    rooms: &Arc<RwLock<HashMap<String, Arc<RoomState>>>>,
    canvas_uuid: &str,
    room: &Arc<RoomState>,
) {
    if room.online.load(Ordering::SeqCst) == 0 {
        let mut guard = rooms.write().await;
        if let Some(current) = guard.get(canvas_uuid) {
            if Arc::ptr_eq(current, room) && current.online.load(Ordering::SeqCst) == 0 {
                guard.remove(canvas_uuid);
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

    let canvas_meta = match fetch_place_canvas(&state.db, &clean_uuid).await {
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
    match state.redis.get_multiplexed_async_connection().await {
        Ok(mut conn) => {
            let stored = load_bucket_state(&mut conn, canvas_uuid, auth.user_id).await;
            let (_bucket, snapshot) = compute_quota_snapshot(stored, now_ms, auth.is_pro);
            snapshot
        }
        Err(err) => {
            tracing::warn!("Redis unavailable while reading quota: {err}");
            let (_bucket, snapshot) = compute_quota_snapshot(None, now_ms, auth.is_pro);
            snapshot
        }
    }
}

async fn persist_placed_pixels(
    state: &AppState,
    canvas_id: i32,
    canvas_uuid: &str,
    user_id: u64,
    pixels: &[IncomingPixel],
) -> Result<(), sqlx::Error> {
    let mut builder: QueryBuilder<'_, sqlx::MySql> = QueryBuilder::new(
        "INSERT INTO canvas_pixels (canvas_id, x, y, color, user_id, placement_id) ",
    );
    builder.push_values(pixels, |mut b, px| {
        b.push_bind(canvas_id)
            .push_bind(px.x)
            .push_bind(px.y)
            .push_bind(&px.color)
            .push_bind(user_id)
            .push_bind(None::<i32>);
    });
    builder.push(
        " ON DUPLICATE KEY UPDATE color = VALUES(color), user_id = VALUES(user_id), placement_id = NULL, updated_at = CURRENT_TIMESTAMP",
    );

    let mut tx = state.db.begin().await?;
    builder.build().execute(&mut *tx).await?;
    sqlx::query("UPDATE canvases SET updated_at = CURRENT_TIMESTAMP WHERE id = ?")
        .bind(canvas_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    if let Ok(mut conn) = state.redis.get_multiplexed_async_connection().await {
        let keys = vec![
            format!("canvas:grid:v1:{canvas_uuid}"),
            format!("canvas:preview:v1:{canvas_uuid}"),
            format!("canvas:data:v2:{canvas_uuid}"),
            "canvas:list:public:v1".to_string(),
        ];
        let _: Result<(), redis::RedisError> = conn.del(keys).await;
    }

    Ok(())
}

async fn handle_socket(
    socket: WebSocket,
    state: AppState,
    canvas_uuid: String,
    canvas_meta: CanvasMeta,
    session: Option<AuthenticatedSession>,
) {
    let room = get_or_create_room(&state.rooms, &canvas_uuid).await;
    let online_count = room.online.fetch_add(1, Ordering::SeqCst) + 1;

    let mut broadcast_rx = room.tx.subscribe();
    let online_msg = serde_json::to_string(&OnlineCountBroadcast {
        count: online_count,
        msg_type: "online_count",
    })
    .unwrap_or_default();
    let _ = room.tx.send(online_msg);

    let (mut ws_sender, mut ws_receiver) = socket.split();
    let (direct_tx, mut direct_rx) = tokio::sync::mpsc::channel::<String>(128);

    let initial_quota = build_quota_for_session(&state, &canvas_uuid, session.as_ref()).await;
    let init_payload = serde_json::to_string(&InitMessage {
        authenticated: session.is_some(),
        canvas_uuid: canvas_uuid.clone(),
        is_closed: canvas_meta.is_closed,
        msg_type: "init",
        online_count,
        palette: PALETTE_COLORS,
        quota: initial_quota,
    })
    .unwrap_or_default();

    if ws_sender.send(Message::Text(init_payload)).await.is_err() {
        room.online.fetch_sub(1, Ordering::SeqCst);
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
                            if ws_sender.send(Message::Text(room_msg)).await.is_err() {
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

                        let latest_meta = match fetch_place_canvas(&state.db, &canvas_uuid).await {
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
                                message: format!(
                                    "Maximum batch size is {max_allowed} pixels."
                                ),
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

                        let mut redis_conn = match state.redis.get_multiplexed_async_connection().await
                        {
                            Ok(conn) => conn,
                            Err(err) => {
                                tracing::error!("Redis unavailable for quota consumption: {err}");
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

                        let stored_bucket =
                            load_bucket_state(&mut redis_conn, &canvas_uuid, auth.user_id).await;
                        let now_ms = current_epoch_ms();
                        let count = normalized_pixels.len() as u32;

                        let (next_bucket, next_quota) = match consume_charges(
                            stored_bucket,
                            count,
                            now_ms,
                            auth.is_pro,
                        ) {
                            Ok(res) => res,
                            Err(current_quota) => {
                                let quota_json = serde_json::to_string(&QuotaMessage {
                                    msg_type: "quota",
                                    quota: current_quota,
                                })
                                .unwrap_or_default();
                                let _ = direct_tx.send(quota_json).await;
                                let err_json = serde_json::to_string(&ErrorMessage {
                                    code: "INSUFFICIENT_CHARGES",
                                    message: "Not enough available pixel charges yet."
                                        .to_string(),
                                    msg_type: "error",
                                })
                                .unwrap_or_default();
                                let _ = direct_tx.send(err_json).await;
                                continue;
                            }
                        };

                        if let Err(err) = save_bucket_state(
                            &mut redis_conn,
                            &canvas_uuid,
                            auth.user_id,
                            &next_bucket,
                        )
                        .await
                        {
                            tracing::error!("Failed saving Redis quota state: {err}");
                            let err_json = serde_json::to_string(&ErrorMessage {
                                code: "SERVICE_UNAVAILABLE",
                                message: "Unable to persist quota update.".to_string(),
                                msg_type: "error",
                            })
                            .unwrap_or_default();
                            let _ = direct_tx.send(err_json).await;
                            continue;
                        }

                        if let Err(err) = persist_placed_pixels(
                            &state,
                            latest_meta.id,
                            &canvas_uuid,
                            auth.user_id,
                            &normalized_pixels,
                        )
                        .await
                        {
                            tracing::error!("Failed persisting placed pixels to MySQL: {err}");
                            let err_json = serde_json::to_string(&ErrorMessage {
                                code: "PERSISTENCE_FAILED",
                                message: "Failed saving placed pixels.".to_string(),
                                msg_type: "error",
                            })
                            .unwrap_or_default();
                            let _ = direct_tx.send(err_json).await;
                            continue;
                        }

                        let batch_msg = serde_json::to_string(&PixelBatchBroadcast {
                            canvas_uuid: canvas_uuid.clone(),
                            msg_type: "pixel_batch",
                            pixels: normalized_pixels,
                            user_id: auth.user_id,
                        })
                        .unwrap_or_default();
                        let _ = room.tx.send(batch_msg);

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
    let remaining = room.online.fetch_sub(1, Ordering::SeqCst).saturating_sub(1);
    let left_msg = serde_json::to_string(&OnlineCountBroadcast {
        count: remaining,
        msg_type: "online_count",
    })
    .unwrap_or_default();
    let _ = room.tx.send(left_msg);
    cleanup_empty_room(&state.rooms, &canvas_uuid, &room).await;
}
