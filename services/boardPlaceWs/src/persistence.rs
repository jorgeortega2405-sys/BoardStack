use redis::AsyncCommands;
use sqlx::mysql::MySqlPool;
use sqlx::QueryBuilder;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, oneshot};

pub const CHUNK_SIZE: u32 = 256;
const CACHE_INVAL_CHANNEL: &str = "boardstack:cache:inval:v1";
const MAX_MYSQL_BATCH_ROWS: usize = 1000;
const PERSIST_CHANNEL_CAPACITY: usize = 32_768;
const RECONCILE_THROTTLE_SECS: u64 = 5;
const SUMMARY_THROTTLE_SECS: u64 = 3;

#[derive(Clone, Debug)]
pub struct PendingPixelWrite {
    pub canvas_id: i32,
    pub canvas_uuid: String,
    pub color: String,
    pub seq: u64,
    pub user_id: u64,
    pub x: u32,
    pub y: u32,
}

enum PersistCommand {
    Enqueue(Vec<PendingPixelWrite>),
    FlushAndExit(oneshot::Sender<()>),
}

#[derive(Clone)]
pub struct PersistenceHandle {
    pending_count: Arc<AtomicUsize>,
    total_accepted: Arc<AtomicU64>,
    total_flushed: Arc<AtomicU64>,
    tx: mpsc::Sender<PersistCommand>,
}

impl PersistenceHandle {
    pub fn spawn(
        db: MySqlPool,
        redis: redis::aio::ConnectionManager,
        flush_interval_ms: u64,
    ) -> Self {
        let (tx, mut rx) = mpsc::channel::<PersistCommand>(PERSIST_CHANNEL_CAPACITY);
        let pending_count = Arc::new(AtomicUsize::new(0));
        let pending_worker = Arc::clone(&pending_count);
        let total_accepted = Arc::new(AtomicU64::new(0));
        let total_flushed = Arc::new(AtomicU64::new(0));
        let total_flushed_worker = Arc::clone(&total_flushed);

        tokio::spawn(async move {
            let mut buffer: HashMap<(i32, u32, u32), PendingPixelWrite> = HashMap::new();
            let mut touched_canvases: HashMap<i32, String> = HashMap::new();
            let mut dirty_chunks: HashSet<(String, u32, u32)> = HashSet::new();
            let mut last_canvas_reconcile: HashMap<i32, Instant> = HashMap::new();
            let mut last_reconciled_counts: HashMap<i32, i64> = HashMap::new();
            let mut last_summary_inval: HashMap<String, Instant> = HashMap::new();
            let mut ticker = tokio::time::interval(Duration::from_millis(flush_interval_ms));
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            ticker.tick().await;

            loop {
                let mut exit_tx: Option<oneshot::Sender<()>> = None;
                let mut tick_fired = false;

                tokio::select! {
                    maybe_cmd = rx.recv() => {
                        match maybe_cmd {
                            Some(PersistCommand::Enqueue(batch)) => {
                                absorb_batch(
                                    batch,
                                    &mut buffer,
                                    &mut touched_canvases,
                                    &mut dirty_chunks,
                                );
                                while buffer.len() < 4000 {
                                    match rx.try_recv() {
                                        Ok(PersistCommand::Enqueue(more)) => {
                                            absorb_batch(
                                                more,
                                                &mut buffer,
                                                &mut touched_canvases,
                                                &mut dirty_chunks,
                                            );
                                        }
                                        Ok(PersistCommand::FlushAndExit(done)) => {
                                            exit_tx = Some(done);
                                            break;
                                        }
                                        Err(_) => break,
                                    }
                                }
                                pending_worker.store(buffer.len(), Ordering::Relaxed);
                            }
                            Some(PersistCommand::FlushAndExit(done)) => {
                                exit_tx = Some(done);
                            }
                            None => break,
                        }
                    }
                    _ = ticker.tick() => {
                        tick_fired = true;
                    }
                }

                let is_shutdown = exit_tx.is_some();
                let should_flush = is_shutdown || tick_fired || buffer.len() >= 2000;

                if should_flush && !buffer.is_empty() {
                    let mut drained: Vec<PendingPixelWrite> =
                        buffer.drain().map(|(_k, v)| v).collect();
                    drained.sort_unstable_by_key(|p| (p.canvas_id, p.x, p.y));

                    let canvases_batch = std::mem::take(&mut touched_canvases);
                    let chunks_batch = std::mem::take(&mut dirty_chunks);
                    pending_worker.store(0, Ordering::Relaxed);

                    let failed_rows = flush_to_mysql_and_redis(
                        &db,
                        &redis,
                        &drained,
                        &canvases_batch,
                        &chunks_batch,
                        is_shutdown,
                        &mut last_canvas_reconcile,
                        &mut last_reconciled_counts,
                        &mut last_summary_inval,
                        &total_flushed_worker,
                    )
                    .await;

                    if !failed_rows.is_empty() {
                        absorb_batch(
                            failed_rows,
                            &mut buffer,
                            &mut touched_canvases,
                            &mut dirty_chunks,
                        );
                        pending_worker.store(buffer.len(), Ordering::Relaxed);
                    }
                } else if is_shutdown && !touched_canvases.is_empty() {
                    reconcile_canvas_counts(
                        &db,
                        &touched_canvases,
                        true,
                        &mut last_canvas_reconcile,
                        &mut last_reconciled_counts,
                    )
                    .await;
                    touched_canvases.clear();
                }

                if let Some(done) = exit_tx {
                    let _ = done.send(());
                    break;
                }
            }
        });

        Self {
            pending_count,
            total_accepted,
            total_flushed,
            tx,
        }
    }

    pub async fn enqueue_pixels(&self, pixels: Vec<PendingPixelWrite>) -> Result<(), &'static str> {
        let len = pixels.len() as u64;
        self.tx
            .send(PersistCommand::Enqueue(pixels))
            .await
            .map_err(|_| "Persistence queue is unavailable.")?;
        self.total_accepted.fetch_add(len, Ordering::Relaxed);
        Ok(())
    }

    pub async fn shutdown(&self) {
        let (done_tx, done_rx) = oneshot::channel();
        if self
            .tx
            .send(PersistCommand::FlushAndExit(done_tx))
            .await
            .is_ok()
        {
            let _ = tokio::time::timeout(Duration::from_secs(10), done_rx).await;
        }
    }

    pub fn pending_pixels(&self) -> usize {
        self.pending_count.load(Ordering::Relaxed)
    }

    pub fn total_pixels_accepted(&self) -> u64 {
        self.total_accepted.load(Ordering::Relaxed)
    }

    pub fn total_pixels_flushed(&self) -> u64 {
        self.total_flushed.load(Ordering::Relaxed)
    }
}

fn absorb_batch(
    batch: Vec<PendingPixelWrite>,
    buffer: &mut HashMap<(i32, u32, u32), PendingPixelWrite>,
    touched_canvases: &mut HashMap<i32, String>,
    dirty_chunks: &mut HashSet<(String, u32, u32)>,
) {
    for px in batch {
        let cx = px.x / CHUNK_SIZE;
        let cy = px.y / CHUNK_SIZE;
        touched_canvases
            .entry(px.canvas_id)
            .or_insert_with(|| px.canvas_uuid.clone());
        dirty_chunks.insert((px.canvas_uuid.clone(), cx, cy));
        let key = (px.canvas_id, px.x, px.y);
        match buffer.get(&key) {
            Some(existing) if existing.seq > px.seq => {}
            _ => {
                buffer.insert(key, px);
            }
        }
    }
}

async fn execute_slice_with_retry(
    db: &MySqlPool,
    slice: &[PendingPixelWrite],
) -> Result<(), sqlx::Error> {
    let mut last_err: Option<sqlx::Error> = None;
    for attempt in 1..=3 {
        let mut builder: QueryBuilder<'_, sqlx::MySql> = QueryBuilder::new(
            "INSERT INTO canvas_pixels (canvas_id, x, y, color, user_id, placement_id, seq) ",
        );
        builder.push_values(slice, |mut b, px| {
            b.push_bind(px.canvas_id)
                .push_bind(px.x)
                .push_bind(px.y)
                .push_bind(&px.color)
                .push_bind(px.user_id)
                .push_bind(None::<i32>)
                .push_bind(px.seq);
        });
        builder.push(
            " ON DUPLICATE KEY UPDATE \
              color = IF(VALUES(seq) >= seq, VALUES(color), color), \
              user_id = IF(VALUES(seq) >= seq, VALUES(user_id), user_id), \
              placement_id = IF(VALUES(seq) >= seq, NULL, placement_id), \
              updated_at = IF(VALUES(seq) >= seq, CURRENT_TIMESTAMP, updated_at), \
              seq = GREATEST(seq, VALUES(seq))",
        );

        match builder.build().execute(db).await {
            Ok(_) => return Ok(()),
            Err(err) => {
                last_err = Some(err);
                if attempt < 3 {
                    tokio::time::sleep(Duration::from_millis(100 * (1 << attempt))).await;
                }
            }
        }
    }

    Err(last_err.unwrap())
}

async fn reconcile_canvas_counts(
    db: &MySqlPool,
    touched_canvases: &HashMap<i32, String>,
    force: bool,
    last_canvas_reconcile: &mut HashMap<i32, Instant>,
    last_reconciled_counts: &mut HashMap<i32, i64>,
) -> HashMap<i32, bool> {
    let mut changed_by_canvas: HashMap<i32, bool> = HashMap::new();
    let now = Instant::now();

    for &canvas_id in touched_canvases.keys() {
        let due = force
            || last_canvas_reconcile
                .get(&canvas_id)
                .map(|prev| now.duration_since(*prev).as_secs() >= RECONCILE_THROTTLE_SECS)
                .unwrap_or(true);
        if !due {
            changed_by_canvas.insert(canvas_id, false);
            continue;
        }

        last_canvas_reconcile.insert(canvas_id, now);
        match sqlx::query_scalar::<_, i64>(
            "SELECT CAST(COUNT(*) AS SIGNED) FROM canvas_pixels WHERE canvas_id = ?",
        )
        .bind(canvas_id)
        .fetch_one(db)
        .await
        {
            Ok(exact_count) => {
                let prev = last_reconciled_counts.insert(canvas_id, exact_count);
                let changed = prev.map(|p| p != exact_count).unwrap_or(true);
                changed_by_canvas.insert(canvas_id, changed);
                let _ = sqlx::query(
                    "UPDATE canvases SET placed_pixels_count = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                )
                .bind(exact_count)
                .bind(canvas_id)
                .execute(db)
                .await;
            }
            Err(err) => {
                tracing::warn!("Failed reconciling exact placed_pixels_count for canvas {canvas_id}: {err}");
                changed_by_canvas.insert(canvas_id, false);
            }
        }
    }

    changed_by_canvas
}

async fn flush_to_mysql_and_redis(
    db: &MySqlPool,
    redis: &redis::aio::ConnectionManager,
    pixels: &[PendingPixelWrite],
    touched_canvases: &HashMap<i32, String>,
    dirty_chunks: &HashSet<(String, u32, u32)>,
    force_reconcile: bool,
    last_canvas_reconcile: &mut HashMap<i32, Instant>,
    last_reconciled_counts: &mut HashMap<i32, i64>,
    last_summary_inval: &mut HashMap<String, Instant>,
    total_flushed: &AtomicU64,
) -> Vec<PendingPixelWrite> {
    let mut written_rows = 0u64;
    let mut failed_rows: Vec<PendingPixelWrite> = Vec::new();
    let mut succeeded_canvases: HashMap<i32, String> = HashMap::new();
    let mut succeeded_chunks: HashSet<(String, u32, u32)> = HashSet::new();

    for slice in pixels.chunks(MAX_MYSQL_BATCH_ROWS) {
        match execute_slice_with_retry(db, slice).await {
            Ok(_) => {
                written_rows += slice.len() as u64;
                for px in slice {
                    succeeded_canvases
                        .entry(px.canvas_id)
                        .or_insert_with(|| px.canvas_uuid.clone());
                    succeeded_chunks.insert((
                        px.canvas_uuid.clone(),
                        px.x / CHUNK_SIZE,
                        px.y / CHUNK_SIZE,
                    ));
                }
            }
            Err(err) => {
                tracing::error!("Write-behind MySQL batch upsert failed after retries: {err}");
                failed_rows.extend_from_slice(slice);
            }
        }
    }

    if written_rows > 0 {
        total_flushed.fetch_add(written_rows, Ordering::Relaxed);
    }

    let reconcile_targets = if succeeded_canvases.is_empty() {
        touched_canvases
    } else {
        &succeeded_canvases
    };
    let changed_by_canvas = reconcile_canvas_counts(
        db,
        reconcile_targets,
        force_reconcile,
        last_canvas_reconcile,
        last_reconciled_counts,
    )
    .await;

    let mut summary_changed_by_uuid: HashMap<String, bool> = HashMap::new();
    for (cid, uuid) in reconcile_targets {
        if changed_by_canvas.get(cid).copied().unwrap_or(false) {
            summary_changed_by_uuid.insert(uuid.clone(), true);
        } else {
            summary_changed_by_uuid.entry(uuid.clone()).or_insert(false);
        }
    }

    let active_chunks = if succeeded_chunks.is_empty() {
        dirty_chunks
    } else {
        &succeeded_chunks
    };
    let mut keys_to_del: Vec<String> = Vec::with_capacity(active_chunks.len() + 10);
    for (uuid, cx, cy) in active_chunks {
        keys_to_del.push(format!("canvas:chunk:v1:{uuid}:{cx}:{cy}"));
    }

    let now = Instant::now();
    let mut invalidated_list = false;
    for (uuid, summary_changed) in &summary_changed_by_uuid {
        let should_inval = force_reconcile
            || *summary_changed
            || last_summary_inval
                .get(uuid)
                .map(|prev| now.duration_since(*prev).as_secs() >= SUMMARY_THROTTLE_SECS)
                .unwrap_or(true);
        if should_inval {
            last_summary_inval.insert(uuid.clone(), now);
            keys_to_del.push(format!("canvas:grid:v1:{uuid}"));
            keys_to_del.push(format!("canvas:preview:v1:{uuid}"));
            keys_to_del.push(format!("canvas:data:v2:{uuid}"));
            if *summary_changed {
                keys_to_del.push(format!("canvas:meta:v1:{uuid}"));
                keys_to_del.push(format!("canvas:metapl:v1:{uuid}"));
                if !invalidated_list {
                    keys_to_del.push("canvas:list:public:v1".to_string());
                    invalidated_list = true;
                }
            }
        }
    }

    if !keys_to_del.is_empty() {
        let mut conn = redis.clone();
        let _: Result<(), redis::RedisError> = conn.del(keys_to_del).await;

        let mut chunks_by_canvas: HashMap<&str, Vec<[u32; 2]>> = HashMap::new();
        for (uuid, cx, cy) in active_chunks {
            chunks_by_canvas
                .entry(uuid.as_str())
                .or_default()
                .push([*cx, *cy]);
        }

        for (uuid, chunks) in chunks_by_canvas {
            let summary_invalidated = summary_changed_by_uuid.get(uuid).copied().unwrap_or(false);
            let msg = serde_json::json!({
                "scope": "canvas_pixels",
                "canvasUuid": uuid,
                "chunks": chunks,
                "summaryInvalidated": summary_invalidated
            })
            .to_string();
            let _: Result<i64, redis::RedisError> = conn.publish(CACHE_INVAL_CHANNEL, msg).await;
        }
    }

    failed_rows
}
