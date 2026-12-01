import { centralPool, getAppDatabasePool } from '../config/database.config.js';
import { config } from '../config/env.config.js';
import { deleteFromS3 } from '../services/s3.service.js';
import { encodeRgbPng, parseHexColorToRgb } from '../utils/png.util.js';
import { getAppByCode, recordAdminAuditLog, type AppRow } from '../services/admin-rbac.service.js';
import { getClientIp } from '../utils/ip.util.js';
import { getRedisClient, isRedisReady } from '../config/redis.config.js';
import { getRequestedScope, type ValidatedAdminSession } from '../middlewares/auth.middleware.js';
import { logger } from '../utils/logger.js';
import type { Pool } from 'mysql2/promise';
import type { Request, Response } from 'express';
import type { RowDataPacket } from 'mysql2';
import { sendDesignModerationEmail } from '../services/mail.service.js';
import { sendError, sendSuccess } from '../utils/response.util.js';

const CANVAS_CACHE_DATA_PREFIX = 'canvas:data:v1:';
const CANVAS_CACHE_DATA_V2_PREFIX = 'canvas:data:v2:';
const CANVAS_CACHE_GRID_PREFIX = 'canvas:grid:v1:';
const CANVAS_CACHE_LIST_KEY = 'canvas:list:public:v1';
const CANVAS_CACHE_META_PREFIX = 'canvas:meta:v1:';
const CANVAS_CACHE_METAPL_PREFIX = 'canvas:metapl:v1:';
const CANVAS_CACHE_PREVIEW_PREFIX = 'canvas:preview:v1:';
const DESIGN_UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface AdminDesignRow extends RowDataPacket {
  amount_cents: number;
  canvas_id: number;
  canvas_name: string;
  canvas_uuid: string;
  click_count: number;
  completed_at: string | null;
  created_at: string;
  currency: string;
  file_size_bytes: number;
  height: number;
  hidden_at: string | null;
  hidden_by_user_id: number | null;
  hidden_reason: string | null;
  hover_count: number;
  id: number;
  is_hidden: number;
  link_url: string | null;
  mime_type: string;
  original_filename: string;
  pixel_count: number;
  redirect_count: number;
  s3_key: string;
  s3_url: string;
  title: string | null;
  user_id: number | null;
  uuid: string;
  width: number;
  x: number;
  y: number;
}

function getAdminSession(req: Request): ValidatedAdminSession {
  return (req as any).adminSession as ValidatedAdminSession;
}

async function resolveDesignsAppScope(
  req: Request,
  res: Response
): Promise<{ app: AppRow; dbPool: Pool } | null> {
  const scopeCode = getRequestedScope(req);
  if (scopeCode !== 'board_app_one') {
    sendError(res, 'Designs management is only supported for Board App One.', 400);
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
        `${CANVAS_CACHE_METAPL_PREFIX}${canvasUuid}`,
        `${CANVAS_CACHE_DATA_PREFIX}${canvasUuid}`,
        `${CANVAS_CACHE_DATA_V2_PREFIX}${canvasUuid}`,
        `${CANVAS_CACHE_GRID_PREFIX}${canvasUuid}`,
        `${CANVAS_CACHE_PREVIEW_PREFIX}${canvasUuid}`
      );
    }
    await redis.del(...keys);
  } catch {}
}

async function listAdminDesignsHandler(req: Request, res: Response): Promise<void> {
  try {
    const resolved = await resolveDesignsAppScope(req, res);
    if (!resolved) return;

    const canvasFilter = typeof req.query.canvas === 'string' ? req.query.canvas.trim() : '';
    const visibilityFilter = typeof req.query.visibility === 'string' ? req.query.visibility.trim().toLowerCase() : 'all';
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

    const [[canvasRows], [designRows]] = await Promise.all([
      resolved.dbPool.execute<RowDataPacket[]>(
        'SELECT uuid, name FROM canvases ORDER BY created_at ASC, id ASC'
      ),
      resolved.dbPool.execute<AdminDesignRow[]>(
        `SELECT
           p.id,
           p.uuid,
           p.canvas_id,
           p.user_id,
           p.title,
           p.link_url,
           p.original_filename,
           p.mime_type,
           p.s3_key,
           p.s3_url,
           p.file_size_bytes,
           p.x,
           p.y,
           p.width,
           p.height,
           p.pixel_count,
           p.amount_cents,
           p.currency,
           p.is_hidden,
           p.hidden_at,
           p.hidden_reason,
           p.hidden_by_user_id,
           p.hover_count,
           p.click_count,
           p.redirect_count,
           p.created_at,
           p.completed_at,
           c.uuid AS canvas_uuid,
           c.name AS canvas_name
         FROM canvas_placements p
         INNER JOIN canvases c ON c.id = p.canvas_id
         WHERE p.status = 'completed'
         ORDER BY COALESCE(p.completed_at, p.created_at) DESC, p.id DESC`
      ),
    ]);

    const userIds = Array.from(
      new Set(
        designRows
          .map((row) => (row.user_id ? Number(row.user_id) : 0))
          .filter((id) => id > 0)
      )
    );

    const userMap = new Map<number, { email: string; username: string }>();
    if (userIds.length > 0) {
      const placeholders = userIds.map(() => '?').join(', ');
      const [users] = await centralPool.execute<RowDataPacket[]>(
        `SELECT id, username, email FROM users WHERE id IN (${placeholders})`,
        userIds
      );
      for (const u of users) {
        userMap.set(Number(u.id), {
          email: String(u.email || ''),
          username: String(u.username || ''),
        });
      }
    }

    const mappedAll = designRows.map((row) => {
      const ownerId = row.user_id ? Number(row.user_id) : null;
      const owner = ownerId ? userMap.get(ownerId) || null : null;
      return {
        amount_cents: Number(row.amount_cents) || 0,
        canvas_name: String(row.canvas_name || ''),
        canvas_uuid: String(row.canvas_uuid || ''),
        click_count: Number(row.click_count) || 0,
        completed_at: row.completed_at ? String(row.completed_at) : null,
        created_at: String(row.created_at || ''),
        currency: String(row.currency || 'USD'),
        file_size_bytes: Number(row.file_size_bytes) || 0,
        height: Number(row.height) || 1,
        hidden_at: row.hidden_at ? String(row.hidden_at) : null,
        hidden_reason: row.hidden_reason ? String(row.hidden_reason) : null,
        hover_count: Number(row.hover_count) || 0,
        is_hidden: Boolean(row.is_hidden),
        link_url: row.link_url ? String(row.link_url) : null,
        mime_type: String(row.mime_type || ''),
        original_filename: String(row.original_filename || ''),
        owner_email: owner?.email || '',
        owner_username: owner?.username || (ownerId ? `User #${ownerId}` : 'Unknown'),
        pixel_count: Number(row.pixel_count) || 0,
        redirect_count: Number(row.redirect_count) || 0,
        s3_url: String(row.s3_url || ''),
        title: row.title ? String(row.title) : null,
        user_id: ownerId,
        uuid: String(row.uuid || ''),
        width: Number(row.width) || 1,
        x: Number(row.x) || 0,
        y: Number(row.y) || 0,
      };
    });

    const hiddenDesigns = mappedAll.filter((d) => d.is_hidden).length;
    const totalDesigns = mappedAll.length;
    const visibleDesigns = totalDesigns - hiddenDesigns;
    const totalPixels = mappedAll.reduce((acc, d) => acc + d.pixel_count, 0);

    const filtered = mappedAll.filter((design) => {
      if (canvasFilter && canvasFilter !== 'all' && design.canvas_uuid !== canvasFilter) {
        return false;
      }
      if (visibilityFilter === 'visible' && design.is_hidden) {
        return false;
      }
      if (visibilityFilter === 'hidden' && !design.is_hidden) {
        return false;
      }
      if (search) {
        const hay = [
          design.title || '',
          design.link_url || '',
          design.canvas_name,
          design.uuid,
          design.owner_username,
          design.owner_email,
          design.hidden_reason || '',
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(search)) {
          return false;
        }
      }
      return true;
    });

    sendSuccess(res, {
      appBaseUrl: resolved.app.base_url || '',
      canvases: canvasRows.map((c) => ({
        name: String(c.name || ''),
        uuid: String(c.uuid || ''),
      })),
      designs: filtered,
      summary: {
        hiddenDesigns,
        totalDesigns,
        totalPixels,
        visibleDesigns,
      },
    });
  } catch (error) {
    logger.app.error('[AdminDesigns] Error listing designs:', error);
    sendError(res, 'Failed to load designs.', 500);
  }
}

async function getAdminDesignPreviewHandler(req: Request, res: Response): Promise<void> {
  try {
    const resolved = await resolveDesignsAppScope(req, res);
    if (!resolved) return;

    const designUuid = String(req.params.uuid || '').trim();
    if (!DESIGN_UUID_REGEX.test(designUuid)) {
      sendError(res, 'Invalid design UUID.', 400);
      return;
    }

    const [rows] = await resolved.dbPool.execute<RowDataPacket[]>(
      `SELECT x, y, width, height, pixels_json
       FROM canvas_placements
       WHERE uuid = ? AND status = 'completed'
       LIMIT 1`,
      [designUuid]
    );

    if (rows.length === 0) {
      sendError(res, 'Design not found.', 404);
      return;
    }

    const row = rows[0];
    const rectX = Number(row.x) || 0;
    const rectY = Number(row.y) || 0;
    const width = Math.max(1, Number(row.width) || 1);
    const height = Math.max(1, Number(row.height) || 1);
    const rgbBuffer = new Uint8Array(width * height * 3);
    rgbBuffer.fill(255);

    let parsedPixels: Array<{ color: string; x: number; y: number }> = [];
    try {
      const raw = JSON.parse(String(row.pixels_json || '[]'));
      if (Array.isArray(raw)) {
        parsedPixels = raw;
      }
    } catch {}

    for (const px of parsedPixels) {
      const lx = Number(px.x) - rectX;
      const ly = Number(px.y) - rectY;
      if (lx < 0 || lx >= width || ly < 0 || ly >= height) {
        continue;
      }
      const [r, g, b] = parseHexColorToRgb(String(px.color || '#000000'));
      const offset = (ly * width + lx) * 3;
      rgbBuffer[offset] = r;
      rgbBuffer[offset + 1] = g;
      rgbBuffer[offset + 2] = b;
    }

    const png = encodeRgbPng(width, height, rgbBuffer);
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'private, max-age=120');
    res.status(200).send(png);
  } catch (error) {
    logger.app.error('[AdminDesigns] Error rendering design preview:', error);
    sendError(res, 'Failed to render design preview.', 500);
  }
}

async function toggleAdminDesignVisibilityHandler(req: Request, res: Response): Promise<void> {
  try {
    const resolved = await resolveDesignsAppScope(req, res);
    if (!resolved) return;

    const designUuid = String(req.params.uuid || '').trim();
    if (!DESIGN_UUID_REGEX.test(designUuid)) {
      sendError(res, 'Invalid design UUID.', 400);
      return;
    }

    if (typeof req.body?.isHidden !== 'boolean') {
      sendError(res, 'Boolean isHidden is required.', 400);
      return;
    }

    const isHidden = Boolean(req.body.isHidden);
    const reasonRaw = typeof req.body?.reason === 'string' ? req.body.reason.replace(/[\0\r\n\t]+/g, ' ').trim() : '';
    const hiddenReason = isHidden ? (reasonRaw.slice(0, 255) || null) : null;

    const [rows] = await resolved.dbPool.execute<RowDataPacket[]>(
      `SELECT p.id, p.uuid, p.canvas_id, p.user_id, p.title, p.status, c.uuid AS canvas_uuid, c.name AS canvas_name
       FROM canvas_placements p
       INNER JOIN canvases c ON c.id = p.canvas_id
       WHERE p.uuid = ?
       LIMIT 1`,
      [designUuid]
    );

    if (rows.length === 0 || rows[0].status !== 'completed') {
      sendError(res, 'Design not found.', 404);
      return;
    }

    const design = rows[0];
    const session = getAdminSession(req);

    if (isHidden) {
      await resolved.dbPool.execute(
        'UPDATE canvas_placements SET is_hidden = TRUE, hidden_at = NOW(), hidden_reason = ?, hidden_by_user_id = ? WHERE id = ?',
        [hiddenReason, session.user.id, Number(design.id)]
      );
    } else {
      await resolved.dbPool.execute(
        'UPDATE canvas_placements SET is_hidden = FALSE, hidden_at = NULL, hidden_reason = NULL, hidden_by_user_id = NULL WHERE id = ?',
        [Number(design.id)]
      );
    }

    await resolved.dbPool.execute(
      'UPDATE canvases SET updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [Number(design.canvas_id)]
    );

    const canvasUuid = String(design.canvas_uuid || '');
    await invalidateCanvasCache(canvasUuid);

    await recordAdminAuditLog({
      action: isHidden ? 'design.hide' : 'design.show',
      actorUserId: session.user.id,
      appId: resolved.app.id,
      details: {
        canvasName: String(design.canvas_name || ''),
        canvasUuid,
        hiddenReason,
        isHidden,
        title: design.title ? String(design.title) : null,
        uuid: designUuid,
      },
      ipAddress: getClientIp(req),
      resourceId: designUuid,
      resourceType: 'canvas_design',
      targetUserId: design.user_id ? Number(design.user_id) : null,
    });

    if (design.user_id) {
      try {
        const [ownerRows] = await centralPool.execute<RowDataPacket[]>(
          'SELECT email, username FROM users WHERE id = ? LIMIT 1',
          [Number(design.user_id)]
        );
        if (ownerRows.length > 0 && ownerRows[0].email) {
          const appBaseUrl = String(resolved.app.base_url || '').replace(/\/+$/, '');
          await sendDesignModerationEmail({
            action: isHidden ? 'hidden' : 'restored',
            canvasName: String(design.canvas_name || ''),
            designTitle: design.title ? String(design.title) : null,
            designsUrl: appBaseUrl ? `${appBaseUrl}/designs` : '',
            reason: hiddenReason,
            toEmail: String(ownerRows[0].email),
            username: String(ownerRows[0].username || 'User'),
          });
        }
      } catch (mailErr) {
        logger.app.warn('[AdminDesigns] Failed to send design moderation email:', mailErr);
      }
    }

    sendSuccess(res, {
      hiddenReason,
      isHidden,
      uuid: designUuid,
    });
  } catch (error) {
    logger.app.error('[AdminDesigns] Error toggling design visibility:', error);
    sendError(res, 'Failed to update design visibility.', 500);
  }
}

async function deleteAdminDesignHandler(req: Request, res: Response): Promise<void> {
  try {
    const resolved = await resolveDesignsAppScope(req, res);
    if (!resolved) return;

    const designUuid = String(req.params.uuid || '').trim();
    if (!DESIGN_UUID_REGEX.test(designUuid)) {
      sendError(res, 'Invalid design UUID.', 400);
      return;
    }

    const conn = await resolved.dbPool.getConnection();
    let rollbackHandled = false;
    let s3KeyToDelete = '';
    let canvasUuid = '';
    let canvasName = '';
    let designTitle: string | null = null;
    let ownerUserId: number | null = null;
    let pixelCount = 0;

    try {
      await conn.beginTransaction();

      const [rows] = await conn.query<RowDataPacket[]>(
        `SELECT p.id, p.uuid, p.canvas_id, p.user_id, p.title, p.s3_key, p.pixel_count, p.status,
                c.uuid AS canvas_uuid, c.name AS canvas_name
         FROM canvas_placements p
         INNER JOIN canvases c ON c.id = p.canvas_id
         WHERE p.uuid = ?
         LIMIT 1
         FOR UPDATE`,
        [designUuid]
      );

      if (rows.length === 0 || rows[0].status !== 'completed') {
        await conn.rollback();
        rollbackHandled = true;
        sendError(res, 'Design not found.', 404);
        return;
      }

      const design = rows[0];
      const placementId = Number(design.id);
      const canvasId = Number(design.canvas_id);
      s3KeyToDelete = design.s3_key ? String(design.s3_key) : '';
      canvasUuid = String(design.canvas_uuid || '');
      canvasName = String(design.canvas_name || '');
      designTitle = design.title ? String(design.title) : null;
      ownerUserId = design.user_id ? Number(design.user_id) : null;
      pixelCount = Number(design.pixel_count) || 0;

      await conn.query('DELETE FROM canvas_pixels WHERE placement_id = ?', [placementId]);
      await conn.query('DELETE FROM canvas_placements WHERE id = ?', [placementId]);
      await conn.query('UPDATE canvases SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [canvasId]);

      await conn.commit();
    } catch (err) {
      if (!rollbackHandled) {
        try {
          await conn.rollback();
        } catch {}
      }
      throw err;
    } finally {
      conn.release();
    }

    if (s3KeyToDelete) {
      await deleteFromS3(s3KeyToDelete).catch(() => {});
    }

    await invalidateCanvasCache(canvasUuid);

    const session = getAdminSession(req);
    await recordAdminAuditLog({
      action: 'design.delete',
      actorUserId: session.user.id,
      appId: resolved.app.id,
      details: {
        canvasName,
        canvasUuid,
        pixelCount,
        title: designTitle,
        uuid: designUuid,
      },
      ipAddress: getClientIp(req),
      resourceId: designUuid,
      resourceType: 'canvas_design',
      targetUserId: ownerUserId,
    });

    sendSuccess(res, {
      deletedUuid: designUuid,
    });
  } catch (error) {
    logger.app.error('[AdminDesigns] Error deleting design:', error);
    sendError(res, 'Failed to delete design.', 500);
  }
}

export {
  deleteAdminDesignHandler,
  getAdminDesignPreviewHandler,
  listAdminDesignsHandler,
  toggleAdminDesignVisibilityHandler
};
