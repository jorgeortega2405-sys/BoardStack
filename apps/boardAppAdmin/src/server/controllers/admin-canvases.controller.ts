import { config } from '../config/env.config.js';
import crypto from 'crypto';
import { getAppByCode, recordAdminAuditLog, type AppRow } from '../services/admin-rbac.service.js';
import { getAppDatabasePool } from '../config/database.config.js';
import { getClientIp } from '../utils/ip.util.js';
import { getRequestedScope, type ValidatedAdminSession } from '../middlewares/auth.middleware.js';
import { logger } from '../utils/logger.js';
import type { Pool } from 'mysql2/promise';
import type { Request, Response } from 'express';
import type { RowDataPacket } from 'mysql2';
import { sendError, sendSuccess } from '../utils/response.util.js';

const CANVAS_UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_COLOR_REGEX = /^#[0-9a-f]{6}$/i;
const MAX_DIMENSION = 2000;
const MAX_PRICE_CENTS = 100000;
const MIN_DIMENSION = 10;
const MIN_PRICE_CENTS = 1;

interface CanvasRow extends RowDataPacket {
  background_color: string;
  created_at: string;
  description: string | null;
  height: number;
  id: number;
  is_active: number;
  is_public: number;
  name: string;
  placement_count: number;
  placed_pixels: number;
  price_per_pixel_cents: number;
  revenue_cents: number;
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

function normalizeHexColor(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!HEX_COLOR_REGEX.test(trimmed)) {
    return null;
  }
  return trimmed.toUpperCase();
}

function mapCanvasRow(row: CanvasRow) {
  return {
    background_color: String(row.background_color || '#FFFFFF'),
    created_at: String(row.created_at || ''),
    description: row.description ? String(row.description) : null,
    height: Number(row.height) || 100,
    id: Number(row.id),
    is_active: Boolean(row.is_active),
    is_public: Boolean(row.is_public),
    name: String(row.name || ''),
    placed_pixels: Number(row.placed_pixels || 0),
    placement_count: Number(row.placement_count || 0),
    price_per_pixel_cents: Number(row.price_per_pixel_cents || 50),
    revenue_cents: Number(row.revenue_cents || 0),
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
         c.width,
         c.height,
         c.background_color,
         c.price_per_pixel_cents,
         c.is_public,
         c.is_active,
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

    const backgroundColor = normalizeHexColor(req.body?.backgroundColor ?? '#FFFFFF');
    if (!backgroundColor) {
      sendError(res, 'Invalid background hex color.', 400);
      return;
    }

    const pricePerPixelCents = parsePriceCents(req.body?.pricePerPixelCents ?? 50);
    if (pricePerPixelCents === null) {
      sendError(res, 'Price per pixel must be between 1 and 100000 cents.', 400);
      return;
    }

    const isPublic = req.body?.isPublic !== undefined ? Boolean(req.body.isPublic) : true;
    const isActive = req.body?.isActive !== undefined ? Boolean(req.body.isActive) : true;
    const uuid = crypto.randomUUID();

    await resolved.dbPool.execute(
      `INSERT INTO canvases
       (uuid, name, description, width, height, background_color, price_per_pixel_cents, owner_user_id, is_public, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [uuid, name, description, width, height, backgroundColor, pricePerPixelCents, session.user.id, isPublic, isActive]
    );

    const [createdRows] = await resolved.dbPool.execute<CanvasRow[]>(
      `SELECT
         c.id,
         c.uuid,
         c.name,
         c.description,
         c.width,
         c.height,
         c.background_color,
         c.price_per_pixel_cents,
         c.is_public,
         c.is_active,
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

    const backgroundColor = req.body?.backgroundColor !== undefined
      ? normalizeHexColor(req.body.backgroundColor)
      : String(existing.background_color || '#FFFFFF');
    if (!backgroundColor) {
      sendError(res, 'Invalid background hex color.', 400);
      return;
    }

    const pricePerPixelCents = req.body?.pricePerPixelCents !== undefined
      ? parsePriceCents(req.body.pricePerPixelCents)
      : Number(existing.price_per_pixel_cents);
    if (pricePerPixelCents === null) {
      sendError(res, 'Price per pixel must be between 1 and 100000 cents.', 400);
      return;
    }

    const isPublic = req.body?.isPublic !== undefined ? Boolean(req.body.isPublic) : Boolean(existing.is_public);
    const isActive = req.body?.isActive !== undefined ? Boolean(req.body.isActive) : Boolean(existing.is_active);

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

    await resolved.dbPool.execute(
      `UPDATE canvases
       SET name = ?, description = ?, width = ?, height = ?, background_color = ?, price_per_pixel_cents = ?, is_public = ?, is_active = ?
       WHERE id = ?`,
      [name, description, width, height, backgroundColor, pricePerPixelCents, isPublic, isActive, Number(existing.id)]
    );

    const [updatedRows] = await resolved.dbPool.execute<CanvasRow[]>(
      `SELECT
         c.id,
         c.uuid,
         c.name,
         c.description,
         c.width,
         c.height,
         c.background_color,
         c.price_per_pixel_cents,
         c.is_public,
         c.is_active,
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

export {
  createAdminCanvasHandler,
  listAdminCanvasesHandler,
  toggleAdminCanvasStatusHandler,
  updateAdminCanvasHandler
};
