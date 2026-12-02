use redis::AsyncCommands;
use serde::{Deserialize, Serialize};
use std::time::{SystemTime, UNIX_EPOCH};

pub const BUCKET_TTL_SECONDS: i64 = 86400;
pub const FREE_MAX_CHARGES: u32 = 5;
pub const FREE_RECHARGE_MS: u64 = 45_000;
pub const PRO_MAX_CHARGES: u32 = 15;
pub const PRO_RECHARGE_MS: u64 = 15_000;

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct BucketState {
    pub charges: u32,
    pub last_refill_ms: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaSnapshot {
    pub available: u32,
    pub max: u32,
    pub next_recharge_ms: u64,
    pub recharge_seconds: u64,
}

pub fn current_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn tier_limits(is_pro: bool) -> (u32, u64) {
    if is_pro {
        (PRO_MAX_CHARGES, PRO_RECHARGE_MS)
    } else {
        (FREE_MAX_CHARGES, FREE_RECHARGE_MS)
    }
}

pub fn refill_bucket(state: Option<BucketState>, now_ms: u64, is_pro: bool) -> BucketState {
    let (max_charges, recharge_ms) = tier_limits(is_pro);
    match state {
        None => BucketState {
            charges: max_charges,
            last_refill_ms: now_ms,
        },
        Some(mut current) => {
            if current.charges >= max_charges {
                return BucketState {
                    charges: max_charges,
                    last_refill_ms: now_ms,
                };
            }

            let elapsed = now_ms.saturating_sub(current.last_refill_ms);
            let gained = (elapsed / recharge_ms) as u32;
            if gained > 0 {
                let next_charges = current.charges.saturating_add(gained).min(max_charges);
                if next_charges >= max_charges {
                    current.charges = max_charges;
                    current.last_refill_ms = now_ms;
                } else {
                    current.charges = next_charges;
                    current.last_refill_ms = current
                        .last_refill_ms
                        .saturating_add((gained as u64) * recharge_ms);
                }
            }
            current
        }
    }
}

pub fn compute_quota_snapshot(
    state: Option<BucketState>,
    now_ms: u64,
    is_pro: bool,
) -> (BucketState, QuotaSnapshot) {
    let (max_charges, recharge_ms) = tier_limits(is_pro);
    let updated = refill_bucket(state, now_ms, is_pro);
    let next_recharge_ms = if updated.charges >= max_charges {
        0
    } else {
        let elapsed = now_ms.saturating_sub(updated.last_refill_ms);
        recharge_ms.saturating_sub(elapsed)
    };

    let snapshot = QuotaSnapshot {
        available: updated.charges,
        max: max_charges,
        next_recharge_ms,
        recharge_seconds: recharge_ms / 1000,
    };
    (updated, snapshot)
}

pub fn consume_charges(
    state: Option<BucketState>,
    count: u32,
    now_ms: u64,
    is_pro: bool,
) -> Result<(BucketState, QuotaSnapshot), QuotaSnapshot> {
    let (max_charges, recharge_ms) = tier_limits(is_pro);
    let mut updated = refill_bucket(state, now_ms, is_pro);

    if count == 0 || updated.charges < count {
        let next_recharge_ms = if updated.charges >= max_charges {
            0
        } else {
            recharge_ms.saturating_sub(now_ms.saturating_sub(updated.last_refill_ms))
        };
        return Err(QuotaSnapshot {
            available: updated.charges,
            max: max_charges,
            next_recharge_ms,
            recharge_seconds: recharge_ms / 1000,
        });
    }

    if updated.charges >= max_charges {
        updated.last_refill_ms = now_ms;
    }
    updated.charges -= count;

    let next_recharge_ms = if updated.charges >= max_charges {
        0
    } else {
        recharge_ms.saturating_sub(now_ms.saturating_sub(updated.last_refill_ms))
    };

    let snapshot = QuotaSnapshot {
        available: updated.charges,
        max: max_charges,
        next_recharge_ms,
        recharge_seconds: recharge_ms / 1000,
    };
    Ok((updated, snapshot))
}

pub fn bucket_redis_key(canvas_uuid: &str, user_id: u64) -> String {
    format!("place:bucket:v1:{canvas_uuid}:{user_id}")
}

pub async fn load_bucket_state(
    conn: &mut redis::aio::MultiplexedConnection,
    canvas_uuid: &str,
    user_id: u64,
) -> Option<BucketState> {
    let key = bucket_redis_key(canvas_uuid, user_id);
    let raw: Option<String> = conn.get(key).await.ok()?;
    raw.and_then(|s| serde_json::from_str::<BucketState>(&s).ok())
}

pub async fn save_bucket_state(
    conn: &mut redis::aio::MultiplexedConnection,
    canvas_uuid: &str,
    user_id: u64,
    state: &BucketState,
) -> Result<(), redis::RedisError> {
    let key = bucket_redis_key(canvas_uuid, user_id);
    let payload = serde_json::to_string(state).unwrap_or_default();
    let _: () = conn
        .set_ex(key, payload, BUCKET_TTL_SECONDS as u64)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn free_bucket_starts_full_and_recharges_every_45s() {
        let now = 1_000_000;
        let (b1, q1) = consume_charges(None, 3, now, false).unwrap();
        assert_eq!(q1.available, 2);
        assert_eq!(q1.max, 5);
        assert_eq!(q1.recharge_seconds, 45);
        assert_eq!(q1.next_recharge_ms, 45_000);

        let (_b2, q2) = compute_quota_snapshot(Some(b1.clone()), now + 50_000, false);
        assert_eq!(q2.available, 3);
        assert_eq!(q2.next_recharge_ms, 40_000);

        let (_b3, q3) = compute_quota_snapshot(Some(b1), now + 200_000, false);
        assert_eq!(q3.available, 5);
        assert_eq!(q3.next_recharge_ms, 0);
    }

    #[test]
    fn pro_bucket_allows_15_and_recharges_every_15s() {
        let now = 2_000_000;
        let (b1, q1) = consume_charges(None, 15, now, true).unwrap();
        assert_eq!(q1.available, 0);
        assert_eq!(q1.max, 15);
        assert_eq!(q1.recharge_seconds, 15);
        assert_eq!(q1.next_recharge_ms, 15_000);

        let denied = consume_charges(Some(b1.clone()), 1, now + 5_000, true).unwrap_err();
        assert_eq!(denied.available, 0);
        assert_eq!(denied.next_recharge_ms, 10_000);

        let (_b2, q2) = compute_quota_snapshot(Some(b1), now + 31_000, true);
        assert_eq!(q2.available, 2);
        assert_eq!(q2.next_recharge_ms, 14_000);
    }
}
