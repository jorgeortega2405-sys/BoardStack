import { config } from '../config/env.config.js';
import crypto from 'crypto';
import { getAppByCode, recordAdminAuditLog, type AppRow } from '../services/admin-rbac.service.js';
import { getAppDatabasePool } from '../config/database.config.js';
import { getClientIp } from '../utils/ip.util.js';
import { getRedisClient, isRedisReady } from '../config/redis.config.js';
import { getRequestedScope, type ValidatedAdminSession } from '../middlewares/auth.middleware.js';
import { logger } from '../utils/logger.js';
import type { Pool } from 'mysql2/promise';
import type { Request, Response } from 'express';
import type { RowDataPacket } from 'mysql2';
import { sendError, sendSuccess } from '../utils/response.util.js';

const CANVAS_CACHE_DATA_PREFIX = 'canvas:data:v1:';
const CANVAS_CACHE_LIST_KEY = 'canvas:list:public:v1';
const CANVAS_CACHE_META_PREFIX = 'canvas:meta:v1:';
const CANVAS_CACHE_PREVIEW_PREFIX = 'canvas:preview:v1:';
const CANVAS_UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_CANVAS_BACKGROUND = '#FFFFFF';
const LANG_CODE_REGEX = /^[a-z]{2,5}$/i;
const MAX_DIMENSION = 2000;
const MAX_PRICE_CENTS = 100000;
const MIN_DIMENSION = 10;
const MIN_PRICE_CENTS = 1;

interface CanvasTranslationEntry {
  description: string | null;
  name: string;
}

type CanvasTranslationsMap = Record<string, CanvasTranslationEntry>;

interface CanvasRow extends RowDataPacket {
  background_color: string;
  closed_at: string | null;
  created_at: string;
  description: string | null;
  height: number;
  id: number;
  is_active: number;
  is_closed: number;
  is_public: number;
  name: string;
  placement_count: number;
  placed_pixels: number;
  price_per_pixel_cents: number;
  revenue_cents: number;
  translations_json: unknown;
  updated_at: string;
  uuid: string;
  width: number;
}

function getAdminSession(req: Request): ValidatedAdminSession {
  return (req as any).adminSession as ValidatedAdminSession;
}

async function resolveCanvasAppScope(
  req: Request,
  res: Response
): Promise<{ app: AppRow; dbPool: Pool } | null> {
  const scopeCode = getRequestedScope(req);
  if (scopeCode !== 'board_app_one') {
    sendError(res, 'Canvases are only supported for Board App One.', 400);
    return null;
  }

  const app = await getAppByCode(scopeCode);
  if (!app) {
    sendError(res, 'Application not found.', 404);
    return null;
  }

  const resolvedDbName = String(app.db_name || config.db.appOneName || '').trim();
  if (!resolvedDbName) {
    sendError(res, 'Target application database is not configured.', 500);
    return null;
  }

  return {
    app,
    dbPool: getAppDatabasePool(resolvedDbName),
  };
}

function parseCanvasName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[\0\r\n\t]+/g, ' ').trim();
  if (cleaned.length < 2 || cleaned.length > 120) {
    return null;
  }
  return cleaned;
}

function parseCanvasDescription(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/\0/g, '').trim();
  if (!cleaned) return null;
  return cleaned.slice(0, 1000);
}

function parseDimension(raw: unknown): number | null {
  const num = Number(raw);
  if (!Number.isInteger(num) || num < MIN_DIMENSION || num > MAX_DIMENSION) {
    return null;
  }
  return num;
}

function parsePriceCents(raw: unknown): number | null {
  const num = Number(raw);
  if (!Number.isInteger(num) || num < MIN_PRICE_CENTS || num > MAX_PRICE_CENTS) {
    return null;
  }
  return num;
}

function parseTranslationsPayload(
  raw: unknown,
  fallbackName: string,
  fallbackDescription: string | null
): CanvasTranslationsMap {
  const result: CanvasTranslationsMap = {
    es: {
      description: fallbackDescription,
      name: fallbackName,
    },
  };

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return result;
  }

  for (const [rawLang, rawEntry] of Object.entries(raw as Record<string, unknown>)) {
    const lang = rawLang.trim().toLowerCase();
    if (!LANG_CODE_REGEX.test(lang)) {
      continue;
    }
    if (!rawEntry || typeof rawEntry !== 'object') {
      continue;
    }
    const entryObj = rawEntry as Record<string, unknown>;
    const parsedName = parseCanvasName(entryObj.name);
    const parsedDesc = parseCanvasDescription(entryObj.description);
    if (!parsedName) {
      continue;
    }
    result[lang] = {
      description: parsedDesc,
      name: parsedName,
    };
  }

  result.es = {
    description: result.es?.description ?? fallbackDescription,
    name: result.es?.name || fallbackName,
  };

  return result;
}

function parseStoredTranslations(
  raw: unknown,
  fallbackName: string,
  fallbackDescription: string | null
): CanvasTranslationsMap {
  let parsed: unknown = raw;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
  }
  return parseTranslationsPayload(parsed, fallbackName, fallbackDescription);
}

async function invalidateCanvasCache(canvasUuid?: string): Promise<void> {
  if (!isRedisReady()) {
    return;
  }
  try {
    const redis = getRedisClient();
    const keys = [CANVAS_CACHE_LIST_KEY];
    if (canvasUuid) {
      keys.push(
        `${CANVAS_CACHE_META_PREFIX}${canvasUuid}`,
        `${CANVAS_CACHE_DATA_PREFIX}${canvasUuid}`,
        `${CANVAS_CACHE_PREVIEW_PREFIX}${canvasUuid}`
      );
    }
    await redis.del(...keys);
  } catch {}
}

function mapCanvasRow(row: CanvasRow) {
  const baseName = String(row.name || '');
  const baseDesc = row.description ? String(row.description) : null;
  return {
    background_color: DEFAULT_CANVAS_BACKGROUND,
    closed_at: row.closed_at ? String(row.closed_at) : null,
    created_at: String(row.created_at || ''),
    description: baseDesc,
    height: Number(row.height) || 100,
    id: Number(row.id),
    is_active: Boolean(row.is_active),
    is_closed: Boolean(row.is_closed),
    is_public: Boolean(row.is_public),
    name: baseName,
    placed_pixels: Number(row.placed_pixels || 0),
    placement_count: Number(row.placement_count || 0),
    price_per_pixel_cents: Number(row.price_per_pixel_cents || 50),
    revenue_cents: Number(row.revenue_cents || 0),
    translations: parseStoredTranslations(row.translations_json, baseName, baseDesc),
    updated_at: String(row.updated_at || ''),
    uuid: String(row.uuid || ''),
    width: Number(row.width) || 100,
  };
}

async function listAdminCanvasesHandler(req: Request, res: Response): Promise<void> {
  try {
    const resolved = await resolveCanvasAppScope(req, res);
    if (!resolved) return;

    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim().toLowerCase() : 'all';

    const [rows] = await resolved.dbPool.execute<CanvasRow[]>(
      `SELECT
         c.id,
         c.uuid,
         c.name,
         c.description,
         c.translations_json,
         c.width,
         c.height,
         c.background_color,
         c.price_per_pixel_cents,
         c.is_public,
         c.is_active,
         c.is_closed,
         c.closed_at,
         c.created_at,
         c.updated_at,
         (SELECT COUNT(*) FROM canvas_pixels cp WHERE cp.canvas_id = c.id) AS placed_pixels,
         (SELECT COUNT(*) FROM canvas_placements pl WHERE pl.canvas_id = c.id AND pl.status = 'completed') AS placement_count,
         (SELECT COALESCE(SUM(pl.amount_cents), 0) FROM canvas_placements pl WHERE pl.canvas_id = c.id AND pl.status = 'completed') AS revenue_cents
       FROM canvases c
       ORDER BY c.created_at DESC, c.id DESC`
    );

    const allCanvases = rows.map(mapCanvasRow);
    const activeCanvases = allCanvases.filter((c) => c.is_active).length;
    const inactiveCanvases = allCanvases.length - activeCanvases;
    const totalPixelsPlaced = allCanvases.reduce((acc, c) => acc + c.placed_pixels, 0);

    const filtered = allCanvases.filter((canvas) => {
      if (statusFilter === 'active' && !canvas.is_active) {
        return false;
      }
      if (statusFilter === 'inactive' && canvas.is_active) {
        return false;
      }
      if (search) {
        const hay = `${canvas.name} ${canvas.description || ''} ${canvas.uuid}`.toLowerCase();
        if (!hay.includes(search)) {
          return false;
        }
      }
      return true;
    });

    sendSuccess(res, {
      appBaseUrl: resolved.app.base_url || '',
      canvases: filtered,
      summary: {
        activeCanvases,
        inactiveCanvases,
        totalCanvases: allCanvases.length,
        totalPixelsPlaced,
      },
    });
  } catch (error) {
    logger.app.error('[AdminCanvases] Error listing canvases:', error);
    sendError(res, 'Failed to load canvases.', 500);
  }
}

async function createAdminCanvasHandler(req: Request, res: Response): Promise<void> {
  try {
    const resolved = await resolveCanvasAppScope(req, res);
    if (!resolved) return;

    const session = getAdminSession(req);
    const name = parseCanvasName(req.body?.name);
    if (!name) {
      sendError(res, 'Canvas name must be between 2 and 120 characters.', 400);
      return;
    }

    const description = parseCanvasDescription(req.body?.description);
    const width = parseDimension(req.body?.width);
    const height = parseDimension(req.body?.height);
    if (width === null || height === null) {
      sendError(res, 'Width and height must be integers between 10 and 2000.', 400);
      return;
    }

    const backgroundColor = DEFAULT_CANVAS_BACKGROUND;

    const pricePerPixelCents = parsePriceCents(req.body?.pricePerPixelCents ?? 50);
    if (pricePerPixelCents === null) {
      sendError(res, 'Price per pixel must be between 1 and 100000 cents.', 400);
      return;
    }

    const isPublic = req.body?.isPublic !== undefined ? Boolean(req.body.isPublic) : true;
    const isActive = req.body?.isActive !== undefined ? Boolean(req.body.isActive) : true;
    const isClosed = req.body?.isClosed !== undefined ? Boolean(req.body.isClosed) : false;
    const translations = parseTranslationsPayload(req.body?.translations, name, description);
    const canonicalName = translations.es.name;
    const canonicalDescription = translations.es.description;
    const uuid = crypto.randomUUID();

    await resolved.dbPool.execute(
      `INSERT INTO canvases
       (uuid, name, description, translations_json, width, height, background_color, price_per_pixel_cents, owner_user_id, is_public, is_active, is_closed, closed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${isClosed ? 'NOW()' : 'NULL'})`,
      [
        uuid,
        canonicalName,
        canonicalDescription,
        JSON.stringify(translations),
        width,
        height,
        backgroundColor,
        pricePerPixelCents,
        session.user.id,
        isPublic,
        isActive,
        isClosed,
      ]
    );

    await invalidateCanvasCache(uuid);

    const [createdRows] = await resolved.dbPool.execute<CanvasRow[]>(
      `SELECT
         c.id,
         c.uuid,
         c.name,
         c.description,
         c.translations_json,
         c.width,
         c.height,
         c.background_color,
         c.price_per_pixel_cents,
         c.is_public,
         c.is_active,
         c.is_closed,
         c.closed_at,
         c.created_at,
         c.updated_at,
         0 AS placed_pixels,
         0 AS placement_count,
         0 AS revenue_cents
       FROM canvases c
       WHERE c.uuid = ?
       LIMIT 1`,
      [uuid]
    );

    await recordAdminAuditLog({
      action: 'canvas.create',
      actorUserId: session.user.id,
      appId: resolved.app.id,
      details: {
        backgroundColor,
        height,
        isActive,
        isPublic,
        name,
        pricePerPixelCents,
        uuid,
        width,
      },
      ipAddress: getClientIp(req),
      resourceId: uuid,
      resourceType: 'canvas',
    });

    sendSuccess(
      res,
      {
        canvas: createdRows[0] ? mapCanvasRow(createdRows[0]) : null,
      },
      201
    );
  } catch (error) {
    logger.app.error('[AdminCanvases] Error creating canvas:', error);
    sendError(res, 'Failed to create canvas.', 500);
  }
}

async function updateAdminCanvasHandler(req: Request, res: Response): Promise<void> {
  try {
    const resolved = await resolveCanvasAppScope(req, res);
    if (!resolved) return;

    const uuid = String(req.params.uuid || '').trim();
    if (!CANVAS_UUID_REGEX.test(uuid)) {
      sendError(res, 'Invalid canvas UUID.', 400);
      return;
    }

    const [existingRows] = await resolved.dbPool.execute<CanvasRow[]>(
      'SELECT * FROM canvases WHERE uuid = ? LIMIT 1',
      [uuid]
    );

    if (existingRows.length === 0) {
      sendError(res, 'Canvas not found.', 404);
      return;
    }

    const existing = existingRows[0];
    const name = req.body?.name !== undefined ? parseCanvasName(req.body.name) : String(existing.name);
    if (!name) {
      sendError(res, 'Canvas name must be between 2 and 120 characters.', 400);
      return;
    }

    const description = req.body?.description !== undefined
      ? parseCanvasDescription(req.body.description)
      : (existing.description ? String(existing.description) : null);

    const width = req.body?.width !== undefined ? parseDimension(req.body.width) : Number(existing.width);
    const height = req.body?.height !== undefined ? parseDimension(req.body.height) : Number(existing.height);
    if (width === null || height === null) {
      sendError(res, 'Width and height must be integers between 10 and 2000.', 400);
      return;
    }

    const backgroundColor = DEFAULT_CANVAS_BACKGROUND;

    const pricePerPixelCents = req.body?.pricePerPixelCents !== undefined
      ? parsePriceCents(req.body.pricePerPixelCents)
      : Number(existing.price_per_pixel_cents);
    if (pricePerPixelCents === null) {
      sendError(res, 'Price per pixel must be between 1 and 100000 cents.', 400);
      return;
    }

    const isPublic = req.body?.isPublic !== undefined ? Boolean(req.body.isPublic) : Boolean(existing.is_public);
    const isActive = req.body?.isActive !== undefined ? Boolean(req.body.isActive) : Boolean(existing.is_active);
    const isClosed = req.body?.isClosed !== undefined ? Boolean(req.body.isClosed) : Boolean(existing.is_closed);

    if (width < Number(existing.width) || height < Number(existing.height)) {
      const [maxRows] = await resolved.dbPool.execute<RowDataPacket[]>(
        'SELECT MAX(x) AS max_x, MAX(y) AS max_y FROM canvas_pixels WHERE canvas_id = ?',
        [Number(existing.id)]
      );
      const maxX = maxRows[0]?.max_x !== null && maxRows[0]?.max_x !== undefined ? Number(maxRows[0].max_x) : -1;
      const maxY = maxRows[0]?.max_y !== null && maxRows[0]?.max_y !== undefined ? Number(maxRows[0].max_y) : -1;
      if (maxX >= width || maxY >= height) {
        sendError(res, 'Cannot shrink canvas below already occupied pixel coordinates.', 409, {
          code: 'CANVAS_DIMENSIONS_CONFLICT',
        });
        return;
      }
    }

    const baseTranslationsSource = req.body?.translations !== undefined
      ? req.body.translations
      : parseStoredTranslations(existing.translations_json, name, description);
    const translations = parseTranslationsPayload(baseTranslationsSource, name, description);
    if (req.body?.name !== undefined || req.body?.description !== undefined) {
      translations.es = {
        description,
        name,
      };
    }

    const closedAtSql = isClosed ? 'COALESCE(closed_at, NOW())' : 'NULL';
    await resolved.dbPool.execute(
      `UPDATE canvases
       SET name = ?, description = ?, translations_json = ?, width = ?, height = ?, background_color = ?, price_per_pixel_cents = ?, is_public = ?, is_active = ?, is_closed = ?, closed_at = ${closedAtSql}
       WHERE id = ?`,
      [
        translations.es.name,
        translations.es.description,
        JSON.stringify(translations),
        width,
        height,
        backgroundColor,
        pricePerPixelCents,
        isPublic,
        isActive,
        isClosed,
        Number(existing.id),
      ]
    );

    if (isClosed) {
      await resolved.dbPool.execute(
        'UPDATE canvas_placements SET status = ?, reserved_until = NULL WHERE canvas_id = ? AND status = ?',
        ['cancelled', Number(existing.id), 'pending']
      );
    }

    await invalidateCanvasCache(uuid);

    await invalidateCanvasCache(uuid);

    const [updatedRows] = await resolved.dbPool.execute<CanvasRow[]>(
      `SELECT
         c.id,
         c.uuid,
         c.name,
         c.description,
         c.translations_json,
         c.width,
         c.height,
         c.background_color,
         c.price_per_pixel_cents,
         c.is_public,
         c.is_active,
         c.is_closed,
         c.closed_at,
         c.created_at,
         c.updated_at,
         (SELECT COUNT(*) FROM canvas_pixels cp WHERE cp.canvas_id = c.id) AS placed_pixels,
         (SELECT COUNT(*) FROM canvas_placements pl WHERE pl.canvas_id = c.id AND pl.status = 'completed') AS placement_count,
         (SELECT COALESCE(SUM(pl.amount_cents), 0) FROM canvas_placements pl WHERE pl.canvas_id = c.id AND pl.status = 'completed') AS revenue_cents
       FROM canvases c
       WHERE c.id = ?
       LIMIT 1`,
      [Number(existing.id)]
    );

    const session = getAdminSession(req);
    await recordAdminAuditLog({
      action: 'canvas.update',
      actorUserId: session.user.id,
      appId: resolved.app.id,
      details: {
        backgroundColor,
        height,
        isActive,
        isPublic,
        name,
        pricePerPixelCents,
        uuid,
        width,
      },
      ipAddress: getClientIp(req),
      resourceId: uuid,
      resourceType: 'canvas',
    });

    sendSuccess(res, {
      canvas: updatedRows[0] ? mapCanvasRow(updatedRows[0]) : null,
    });
  } catch (error) {
    logger.app.error('[AdminCanvases] Error updating canvas:', error);
    sendError(res, 'Failed to update canvas.', 500);
  }
}

async function toggleAdminCanvasStatusHandler(req: Request, res: Response): Promise<void> {
  try {
    const resolved = await resolveCanvasAppScope(req, res);
    if (!resolved) return;

    const uuid = String(req.params.uuid || '').trim();
    if (!CANVAS_UUID_REGEX.test(uuid)) {
      sendError(res, 'Invalid canvas UUID.', 400);
      return;
    }

    if (typeof req.body?.isActive !== 'boolean') {
      sendError(res, 'Boolean isActive is required.', 400);
      return;
    }

    const [existingRows] = await resolved.dbPool.execute<RowDataPacket[]>(
      'SELECT id, name, is_public FROM canvases WHERE uuid = ? LIMIT 1',
      [uuid]
    );

    if (existingRows.length === 0) {
      sendError(res, 'Canvas not found.', 404);
      return;
    }

    const existing = existingRows[0];
    const isActive = Boolean(req.body.isActive);
    const isPublic = req.body?.isPublic !== undefined ? Boolean(req.body.isPublic) : Boolean(existing.is_public);

    await resolved.dbPool.execute(
      'UPDATE canvases SET is_active = ?, is_public = ? WHERE id = ?',
      [isActive, isPublic, Number(existing.id)]
    );

    await invalidateCanvasCache(uuid);

    const session = getAdminSession(req);
    await recordAdminAuditLog({
      action: isActive ? 'canvas.enable' : 'canvas.disable',
      actorUserId: session.user.id,
      appId: resolved.app.id,
      details: {
        isActive,
        isPublic,
        name: String(existing.name || ''),
        uuid,
      },
      ipAddress: getClientIp(req),
      resourceId: uuid,
      resourceType: 'canvas',
    });

    sendSuccess(res, {
      isActive,
      isPublic,
      uuid,
    });
  } catch (error) {
    logger.app.error('[AdminCanvases] Error toggling canvas status:', error);
    sendError(res, 'Failed to update canvas status.', 500);
  }
}

async function toggleAdminCanvasClosedHandler(req: Request, res: Response): Promise<void> {
  try {
    const resolved = await resolveCanvasAppScope(req, res);
    if (!resolved) return;

    const uuid = String(req.params.uuid || '').trim();
    if (!CANVAS_UUID_REGEX.test(uuid)) {
      sendError(res, 'Invalid canvas UUID.', 400);
      return;
    }

    if (typeof req.body?.isClosed !== 'boolean') {
      sendError(res, 'Boolean isClosed is required.', 400);
      return;
    }

    const [existingRows] = await resolved.dbPool.execute<RowDataPacket[]>(
      'SELECT id, name FROM canvases WHERE uuid = ? LIMIT 1',
      [uuid]
    );

    if (existingRows.length === 0) {
      sendError(res, 'Canvas not found.', 404);
      return;
    }

    const existing = existingRows[0];
    const isClosed = Boolean(req.body.isClosed);

    await resolved.dbPool.execute(
      `UPDATE canvases SET is_closed = ?, closed_at = ${isClosed ? 'NOW()' : 'NULL'} WHERE id = ?`,
      [isClosed, Number(existing.id)]
    );

    if (isClosed) {
      await resolved.dbPool.execute(
        'UPDATE canvas_placements SET status = ?, reserved_until = NULL WHERE canvas_id = ? AND status = ?',
        ['cancelled', Number(existing.id), 'pending']
      );
    }

    await invalidateCanvasCache(uuid);

    const session = getAdminSession(req);
    await recordAdminAuditLog({
      action: isClosed ? 'canvas.close' : 'canvas.reopen',
      actorUserId: session.user.id,
      appId: resolved.app.id,
      details: {
        isClosed,
        name: String(existing.name || ''),
        uuid,
      },
      ipAddress: getClientIp(req),
      resourceId: uuid,
      resourceType: 'canvas',
    });

    sendSuccess(res, {
      isClosed,
      uuid,
    });
  } catch (error) {
    logger.app.error('[AdminCanvases] Error toggling canvas closed state:', error);
    sendError(res, 'Failed to update canvas purchase status.', 500);
  }
}

async function translateAdminCanvasHandler(req: Request, res: Response): Promise<void> {
  try {
    const resolved = await resolveCanvasAppScope(req, res);
    if (!resolved) return;

    const name = parseCanvasName(req.body?.name);
    if (!name) {
      sendError(res, 'Canvas name must be between 2 and 120 characters.', 400);
      return;
    }

    const description = parseCanvasDescription(req.body?.description);
    const rawSourceLang = typeof req.body?.sourceLang === 'string' ? req.body.sourceLang.trim().toLowerCase() : 'es';
    const sourceLang = LANG_CODE_REGEX.test(rawSourceLang) ? rawSourceLang : 'es';

    const rawTargets = Array.isArray(req.body?.targetLangs) ? req.body.targetLangs : [];
    const targetLangs: string[] = [sourceLang];
    const seen = new Set<string>([sourceLang]);

    for (const item of rawTargets) {
      if (typeof item !== 'string') continue;
      const code = item.trim().toLowerCase();
      if (!LANG_CODE_REGEX.test(code) || seen.has(code)) {
        continue;
      }
      seen.add(code);
      targetLangs.push(code);
      if (targetLangs.length >= 30) {
        break;
      }
    }

    const apiKey = config.gemini.apiKey;
    const model = config.gemini.model;
    if (!apiKey || !model) {
      sendError(res, 'AI translation service is not configured.', 503);
      return;
    }

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const promptText = [
      `Step 1: Proofread, fix spelling, accents, punctuation, and lightly polish the title and description in the source language ("${sourceLang}") so they read naturally and professionally while keeping the exact brand meaning.`,
      `Step 2: Return the corrected "${sourceLang}" version AND translate that corrected version accurately into every other ISO language code in targetLangs.`,
      'Every returned name must be 2 to 120 characters; every description must be <= 1000 characters (or empty string if source description is empty).',
      `Input JSON: ${JSON.stringify({ description: description || '', name, sourceLang, targetLangs })}`,
    ].join('\n');

    const requestBody = {
      contents: [{ parts: [{ text: promptText }], role: 'user' }],
      generationConfig: {
        maxOutputTokens: 8192,
        responseMimeType: 'application/json',
        responseSchema: {
          properties: {
            items: {
              items: {
                properties: {
                  description: { type: 'STRING' },
                  lang: { type: 'STRING' },
                  name: { type: 'STRING' },
                },
                required: ['lang', 'name', 'description'],
                type: 'OBJECT',
              },
              type: 'ARRAY',
            },
          },
          required: ['items'],
          type: 'OBJECT',
        },
        temperature: 0.1,
        thinkingConfig: {
          thinkingLevel: 'minimal',
        },
      },
    };

    const controller = new AbortController();
    const timeoutHandle = setTimeout(() => controller.abort(), config.gemini.timeoutMs);
    let fetchResponse: globalThis.Response;

    try {
      fetchResponse = await fetch(endpoint, {
        body: JSON.stringify(requestBody),
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        method: 'POST',
        signal: controller.signal,
      });
      clearTimeout(timeoutHandle);
    } catch (err) {
      clearTimeout(timeoutHandle);
      logger.app.error('[AdminCanvases] AI translation request failed:', err);
      sendError(res, 'Failed to translate canvas content with AI.', 502);
      return;
    }

    let responseJson: any = null;
    try {
      responseJson = await fetchResponse.json();
    } catch {
      responseJson = null;
    }

    if (!fetchResponse.ok) {
      logger.app.error(`[AdminCanvases] Gemini translation returned HTTP ${fetchResponse.status}`, {
        apiError: responseJson?.error?.message || 'Unknown Gemini error',
      });
      sendError(res, 'Failed to translate canvas content with AI.', 502);
      return;
    }

    const rawText = responseJson?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (typeof rawText !== 'string' || !rawText.trim()) {
      sendError(res, 'AI translation returned an empty response.', 502);
      return;
    }

    let parsedJson: any;
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      sendError(res, 'AI translation returned invalid JSON.', 502);
      return;
    }

    const items = Array.isArray(parsedJson?.items) ? parsedJson.items : [];
    const translations: CanvasTranslationsMap = {};

    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const lang = typeof item.lang === 'string' ? item.lang.trim().toLowerCase() : '';
      if (!seen.has(lang)) continue;
      const translatedName = parseCanvasName(item.name);
      if (!translatedName) continue;
      const translatedDesc = description ? parseCanvasDescription(item.description) : null;
      translations[lang] = {
        description: translatedDesc,
        name: translatedName,
      };
    }

    sendSuccess(res, { translations });
  } catch (error) {
    logger.app.error('[AdminCanvases] Error translating canvas content:', error);
    sendError(res, 'Failed to translate canvas content with AI.', 502);
  }
}

export {
  createAdminCanvasHandler,
  listAdminCanvasesHandler,
  toggleAdminCanvasClosedHandler,
  toggleAdminCanvasStatusHandler,
  translateAdminCanvasHandler,
  updateAdminCanvasHandler
};
