use redis::AsyncCommands;
use sqlx::mysql::MySqlPool;
use sqlx::QueryBuilder;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, oneshot, Notify};

pub const CHUNK_SIZE: u32 = 256;
const MAX_MYSQL_BATCH_ROWS: usize = 1000;
const PERSIST_CHANNEL_CAPACITY: usize = 32_768;
const SUMMARY_THROTTLE_SECS: u64 = 3;
const UPDATED_AT_THROTTLE_SECS: u64 = 5;

#[derive(Clone, Debug)]
pub struct PendingPixelWrite {
    pub canvas_id: i32,
    pub canvas_uuid: String,
    pub color: String,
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
    wakeup: Arc<Notify>,
}

impl PersistenceHandle {
    pub fn spawn(
        db: MySqlPool,
        redis: redis::aio::ConnectionManager,
        flush_interval_ms: u64,
    ) -> Self {
        let (tx, mut rx) = mpsc::channel::<PersistCommand>(PERSIST_CHANNEL_CAPACITY);
        let wakeup = Arc::new(Notify::new());
        let wakeup_worker = Arc::clone(&wakeup);
        let pending_count = Arc::new(AtomicUsize::new(0));
        let pending_worker = Arc::clone(&pending_count);
        let total_accepted = Arc::new(AtomicU64::new(0));
        let total_flushed = Arc::new(AtomicU64::new(0));
        let total_flushed_worker = Arc::clone(&total_flushed);

        tokio::spawn(async move {
            let mut buffer: HashMap<(i32, u32, u32), PendingPixelWrite> = HashMap::new();
            let mut touched_canvases: HashMap<i32, String> = HashMap::new();
            let mut dirty_chunks: HashSet<(String, u32, u32)> = HashSet::new();
            let mut last_canvas_touch: HashMap<i32, Instant> = HashMap::new();
            let mut last_summary_inval: HashMap<String, Instant> = HashMap::new();
            let mut ticker = tokio::time::interval(Duration::from_millis(flush_interval_ms));
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

            loop {
                let mut exit_tx: Option<oneshot::Sender<()>> = None;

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
                    _ = ticker.tick() => {}
                    _ = wakeup_worker.notified() => {}
                }

                let should_flush = exit_tx.is_some()
                    || buffer.len() >= 2000
                    || !buffer.is_empty();

                if should_flush && !buffer.is_empty() {
                    let drained: Vec<PendingPixelWrite> =
                        buffer.drain().map(|(_k, v)| v).collect();
                    let canvases_batch = std::mem::take(&mut touched_canvases);
                    let chunks_batch = std::mem::take(&mut dirty_chunks);
                    pending_worker.store(0, Ordering::Relaxed);

                    flush_to_mysql_and_redis(
                        &db,
                        &redis,
                        &drained,
                        &canvases_batch,
                        &chunks_batch,
                        &mut last_canvas_touch,
                        &mut last_summary_inval,
                        &total_flushed_worker,
                    )
                    .await;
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
            wakeup,
        }
    }

    pub async fn enqueue_pixels(&self, pixels: Vec<PendingPixelWrite>) -> Result<(), &'static str> {
        let len = pixels.len() as u64;
        self.tx
            .send(PersistCommand::Enqueue(pixels))
            .await
            .map_err(|_| "Persistence queue is unavailable.")?;
        self.total_accepted.fetch_add(len, Ordering::Relaxed);
        if len >= 10 {
            self.wakeup.notify_one();
        }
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
        buffer.insert((px.canvas_id, px.x, px.y), px);
    }
}

async fn flush_to_mysql_and_redis(
    db: &MySqlPool,
    redis: &redis::aio::ConnectionManager,
    pixels: &[PendingPixelWrite],
    touched_canvases: &HashMap<i32, String>,
    dirty_chunks: &HashSet<(String, u32, u32)>,
    last_canvas_touch: &mut HashMap<i32, Instant>,
    last_summary_inval: &mut HashMap<String, Instant>,
    total_flushed: &AtomicU64,
) {
    let mut written_rows = 0u64;

    for slice in pixels.chunks(MAX_MYSQL_BATCH_ROWS) {
        let mut builder: QueryBuilder<'_, sqlx::MySql> = QueryBuilder::new(
            "INSERT INTO canvas_pixels (canvas_id, x, y, color, user_id, placement_id) ",
        );
        builder.push_values(slice, |mut b, px| {
            b.push_bind(px.canvas_id)
                .push_bind(px.x)
                .push_bind(px.y)
                .push_bind(&px.color)
                .push_bind(px.user_id)
                .push_bind(None::<i32>);
        });
        builder.push(
            " ON DUPLICATE KEY UPDATE color = VALUES(color), user_id = VALUES(user_id), placement_id = NULL, updated_at = CURRENT_TIMESTAMP",
        );

        match builder.build().execute(db).await {
            Ok(_) => {
                written_rows += slice.len() as u64;
            }
            Err(err) => {
                tracing::error!("Write-behind MySQL batch upsert failed: {err}");
            }
        }
    }

    if written_rows > 0 {
        total_flushed.fetch_add(written_rows, Ordering::Relaxed);
    }

    let now = Instant::now();
    for &canvas_id in touched_canvases.keys() {
        let should_update = last_canvas_touch
            .get(&canvas_id)
            .map(|prev| now.duration_since(*prev).as_secs() >= UPDATED_AT_THROTTLE_SECS)
            .unwrap_or(true);
        if should_update {
            last_canvas_touch.insert(canvas_id, now);
            let _ = sqlx::query("UPDATE canvases SET updated_at = CURRENT_TIMESTAMP WHERE id = ?")
                .bind(canvas_id)
                .execute(db)
                .await;
        }
    }

    let mut keys_to_del: Vec<String> = Vec::with_capacity(dirty_chunks.len() + 8);
    for (uuid, cx, cy) in dirty_chunks {
        keys_to_del.push(format!("canvas:chunk:v1:{uuid}:{cx}:{cy}"));
    }

    let mut invalidated_list = false;
    for uuid in touched_canvases.values() {
        let should_inval = last_summary_inval
            .get(uuid)
            .map(|prev| now.duration_since(*prev).as_secs() >= SUMMARY_THROTTLE_SECS)
            .unwrap_or(true);
        if should_inval {
            last_summary_inval.insert(uuid.clone(), now);
            keys_to_del.push(format!("canvas:grid:v1:{uuid}"));
            keys_to_del.push(format!("canvas:preview:v1:{uuid}"));
            keys_to_del.push(format!("canvas:data:v2:{uuid}"));
            if !invalidated_list {
                keys_to_del.push("canvas:list:public:v1".to_string());
                invalidated_list = true;
            }
        }
    }

    if !keys_to_del.is_empty() {
        let mut conn = redis.clone();
        let _: Result<(), redis::RedisError> = conn.del(keys_to_del).await;
    }
}
