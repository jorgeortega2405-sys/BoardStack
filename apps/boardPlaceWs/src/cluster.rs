use crate::ws::{IncomingPixel, RoomState};
use futures_util::StreamExt;
use redis::AsyncCommands;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::RwLock;

pub const PLACE_PUBSUB_CHANNEL: &str = "place:pubsub:v1";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ClusterFrameEnvelope {
    canvas_uuid: String,
    origin_node: String,
    pixels: Vec<IncomingPixel>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalPixelBatchBroadcast<'a> {
    canvas_uuid: &'a str,
    pixels: &'a [IncomingPixel],
    #[serde(rename = "type")]
    msg_type: &'static str,
}

pub async fn publish_cluster_frame(
    redis: &redis::aio::ConnectionManager,
    canvas_uuid: &str,
    origin_node: &str,
    pixels: &[IncomingPixel],
) {
    let envelope = ClusterFrameEnvelope {
        canvas_uuid: canvas_uuid.to_string(),
        origin_node: origin_node.to_string(),
        pixels: pixels.to_vec(),
    };
    let Ok(payload) = serde_json::to_string(&envelope) else {
        return;
    };

    let mut conn = redis.clone();
    if let Err(err) = conn.publish::<_, _, i64>(PLACE_PUBSUB_CHANNEL, payload).await {
        tracing::warn!("Failed publishing cross-node cluster frame: {err}");
    }
}

pub fn spawn_cluster_subscriber(
    redis_client: redis::Client,
    self_node_id: String,
    rooms: Arc<RwLock<HashMap<String, Arc<RoomState>>>>,
) {
    tokio::spawn(async move {
        loop {
            let Ok(mut pubsub) = redis_client.get_async_pubsub().await else {
                tracing::warn!("Cluster Pub/Sub connection failed; retrying in 2s.");
                tokio::time::sleep(Duration::from_secs(2)).await;
                continue;
            };

            if let Err(err) = pubsub.subscribe(PLACE_PUBSUB_CHANNEL).await {
                tracing::warn!("Cluster Pub/Sub subscribe failed: {err}; retrying in 2s.");
                tokio::time::sleep(Duration::from_secs(2)).await;
                continue;
            }

            let mut stream = pubsub.on_message();
            while let Some(msg) = stream.next().await {
                let Ok(raw_payload) = msg.get_payload::<String>() else {
                    continue;
                };
                let Ok(envelope) = serde_json::from_str::<ClusterFrameEnvelope>(&raw_payload) else {
                    continue;
                };
                if envelope.origin_node == self_node_id || envelope.pixels.is_empty() {
                    continue;
                }

                let target_room = {
                    let guard = rooms.read().await;
                    guard.get(&envelope.canvas_uuid).cloned()
                };

                if let Some(room) = target_room {
                    if let Ok(local_json) = serde_json::to_string(&LocalPixelBatchBroadcast {
                        canvas_uuid: &envelope.canvas_uuid,
                        msg_type: "pixel_batch",
                        pixels: &envelope.pixels,
                    }) {
                        let _ = room.tx.send(Arc::new(local_json));
                    }
                }
            }

            tracing::warn!("Cluster Pub/Sub stream ended; reconnecting in 1s.");
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    });
}
