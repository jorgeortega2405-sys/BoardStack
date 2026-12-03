import crypto from 'crypto';
import { getRedisClient, isRedisReady } from '../config/redis.config.js';
import { logger } from './logger.js';
import type { Redis } from 'ioredis';

type CacheInvalidationScope =
  | 'all_canvases'
  | 'canvas_full'
  | 'canvas_meta'
  | 'canvas_pixels'
  | 'placement_preview'
  | 'user';

interface CacheInvalidationMessage {
  canvasUuid?: string;
  chunks?: Array<[number, number]>;
  originId?: string;
  placementUuids?: string[];
  scope: CacheInvalidationScope;
  userId?: number;
}

type CacheInvalidationListener = (message: CacheInvalidationMessage) => void;

interface LruEntry<V> {
  bytes: number;
  expiresAt: number | null;
  value: V;
}

class MemoryLruCache<V> {
  private currentBytes = 0;
  private readonly entries = new Map<string, LruEntry<V>>();
  private readonly maxBytes: number;
  private readonly maxEntries: number;

  constructor(options: { maxBytes: number; maxEntries: number }) {
    this.maxBytes = Math.max(1024, Math.floor(options.maxBytes));
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries));
  }

  public get(key: string): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) {
      return undefined;
    }
    if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
      this.currentBytes = Math.max(0, this.currentBytes - entry.bytes);
      this.entries.delete(key);
      return undefined;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  public set(key: string, value: V, bytes: number, ttlMs?: number): void {
    const safeBytes = Math.max(1, Math.floor(bytes));
    if (safeBytes > this.maxBytes) {
      return;
    }

    const existing = this.entries.get(key);
    if (existing) {
      this.currentBytes = Math.max(0, this.currentBytes - existing.bytes);
      this.entries.delete(key);
    }

    while (this.entries.size >= this.maxEntries || this.currentBytes + safeBytes > this.maxBytes) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      const oldestEntry = this.entries.get(oldestKey);
      if (oldestEntry) {
        this.currentBytes = Math.max(0, this.currentBytes - oldestEntry.bytes);
      }
      this.entries.delete(oldestKey);
    }

    const expiresAt = typeof ttlMs === 'number' && ttlMs > 0 ? Date.now() + ttlMs : null;
    this.entries.set(key, {
      bytes: safeBytes,
      expiresAt,
      value,
    });
    this.currentBytes += safeBytes;
  }

  public delete(key: string): boolean {
    const existing = this.entries.get(key);
    if (!existing) {
      return false;
    }
    this.currentBytes = Math.max(0, this.currentBytes - existing.bytes);
    return this.entries.delete(key);
  }

  public deleteByPrefix(prefix: string): number {
    let removed = 0;
    for (const [key, entry] of this.entries.entries()) {
      if (key.startsWith(prefix)) {
        this.currentBytes = Math.max(0, this.currentBytes - entry.bytes);
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  public clear(): void {
    this.entries.clear();
    this.currentBytes = 0;
  }

  public size(): number {
    return this.entries.size;
  }
}

const CACHE_INVAL_CHANNEL = 'boardstack:cache:inval:v1';
const PROCESS_ORIGIN_ID = crypto.randomUUID();
const inFlightRequests = new Map<string, Promise<unknown>>();
const invalidationListeners = new Set<CacheInvalidationListener>();
let subscriberClient: Redis | null = null;
let isSubscriberInitializing = false;

async function singleflight<T>(key: string, loader: () => Promise<T>): Promise<T> {
  const existing = inFlightRequests.get(key) as Promise<T> | undefined;
  if (existing) {
    return existing;
  }

  const promise = (async () => {
    try {
      return await loader();
    } finally {
      inFlightRequests.delete(key);
    }
  })();

  inFlightRequests.set(key, promise);
  return promise;
}

function onCacheInvalidation(listener: CacheInvalidationListener): () => void {
  invalidationListeners.add(listener);
  return () => {
    invalidationListeners.delete(listener);
  };
}

function dispatchCacheInvalidation(message: CacheInvalidationMessage): void {
  for (const listener of invalidationListeners) {
    try {
      listener(message);
    } catch {}
  }
}

async function publishCacheInvalidation(message: Omit<CacheInvalidationMessage, 'originId'>): Promise<void> {
  if (!isRedisReady()) {
    return;
  }
  try {
    const payload: CacheInvalidationMessage = {
      ...message,
      originId: PROCESS_ORIGIN_ID,
    };
    await getRedisClient().publish(CACHE_INVAL_CHANNEL, JSON.stringify(payload));
  } catch {}
}

async function initCacheInvalidationSubscriber(): Promise<void> {
  if (subscriberClient || isSubscriberInitializing) {
    return;
  }
  isSubscriberInitializing = true;

  try {
    const baseClient = getRedisClient();
    const sub = baseClient.duplicate({
      enableOfflineQueue: true,
      lazyConnect: true,
    });
    subscriberClient = sub;

    sub.on('error', (err) => {
      logger.system.warn(`[CachePubSub] Subscriber error: ${err.message}`);
    });

    sub.on('message', (channel: string, rawPayload: string) => {
      if (channel !== CACHE_INVAL_CHANNEL || !rawPayload) {
        return;
      }
      try {
        const parsed = JSON.parse(rawPayload) as CacheInvalidationMessage;
        if (!parsed || typeof parsed.scope !== 'string') {
          return;
        }
        if (parsed.originId && parsed.originId === PROCESS_ORIGIN_ID) {
          return;
        }
        dispatchCacheInvalidation(parsed);
      } catch {}
    });

    await sub.connect();
    await sub.subscribe(CACHE_INVAL_CHANNEL);
    logger.system.info(`[CachePubSub] Subscribed to ${CACHE_INVAL_CHANNEL}`);
  } catch (err: any) {
    logger.system.warn(`[CachePubSub] Failed subscribing to ${CACHE_INVAL_CHANNEL}: ${err?.message || err}`);
    if (subscriberClient) {
      try {
        subscriberClient.disconnect();
      } catch {}
      subscriberClient = null;
    }
  } finally {
    isSubscriberInitializing = false;
  }
}

async function closeCacheInvalidationSubscriber(): Promise<void> {
  if (!subscriberClient) {
    return;
  }
  const sub = subscriberClient;
  subscriberClient = null;
  try {
    await sub.unsubscribe(CACHE_INVAL_CHANNEL);
  } catch {}
  try {
    await sub.quit();
  } catch {
    try {
      sub.disconnect();
    } catch {}
  }
}

export {
  CACHE_INVAL_CHANNEL,
  MemoryLruCache,
  closeCacheInvalidationSubscriber,
  initCacheInvalidationSubscriber,
  onCacheInvalidation,
  publishCacheInvalidation,
  singleflight
};

export type {
  CacheInvalidationListener,
  CacheInvalidationMessage,
  CacheInvalidationScope
};
