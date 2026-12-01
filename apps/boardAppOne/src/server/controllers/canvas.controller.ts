import {
  CanvasPlacementError,
  cancelCanvasPlacementIntent,
  confirmCanvasPlacementPayment,
  createCanvasPlacementIntent,
  deleteUserCanvasDesigns,
  generateUserDesignsAnalyticsPdf,
  getCanvasWithPixelsByUuid,
  isValidCanvasUuid,
  listPublicCanvases,
  listUserCanvasDesigns,
  recordCanvasPlacementEvent,
  renderCanvasPreviewPngByUuid,
  renderPlacementPreviewPngByUuid,
  updateUserCanvasDesignMetadata,
} from '../services/canvas.service.js';
import type { CanvasPlacementEventType } from '../types/canvas.types.js';
import { ContentModerationError } from '../services/moderation.service.js';
import { FileSanitizationError } from '../utils/sanitizer.util.js';
import { getClientIp } from '../utils/ip.util.js';
import { getCurrentUser } from '../middlewares/auth.middleware.js';
import { logger } from '../utils/logger.js';
import type { Request, Response } from 'express';
import { sendError, sendSuccess } from '../utils/response.util.js';

async function listCanvasesHandler(req: Request, res: Response): Promise<void> {
  const lang = typeof req.query.lang === 'string' ? req.query.lang.trim().toLowerCase() : undefined;
  const canvases = await listPublicCanvases(lang);
  sendSuccess(res, { canvases });
}

async function getCanvasByUuidHandler(req: Request, res: Response): Promise<void> {
  const uuid = String(req.params.uuid || '').trim();
  if (!isValidCanvasUuid(uuid)) {
    sendError(res, 'Invalid canvas identifier.', 400);
    return;
  }

  const lang = typeof req.query.lang === 'string' ? req.query.lang.trim().toLowerCase() : undefined;
  const result = await getCanvasWithPixelsByUuid(uuid, lang);
  if (!result) {
    sendError(res, 'Canvas not found.', 404);
    return;
  }

  sendSuccess(res, {
    canvas: result.canvas,
    placements: result.placements,
    pixels: result.pixels,
  });
}

async function getCanvasPreviewHandler(req: Request, res: Response): Promise<void> {
  const uuid = String(req.params.uuid || '').trim();
  if (!isValidCanvasUuid(uuid)) {
    sendError(res, 'Invalid canvas identifier.', 400);
    return;
  }

  const preview = await renderCanvasPreviewPngByUuid(uuid);
  if (!preview) {
    sendError(res, 'Canvas not found.', 404);
    return;
  }

  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'public, max-age=15, must-revalidate');
  res.status(200).send(preview.png);
}

async function createCanvasPlacementIntentHandler(req: Request, res: Response): Promise<void> {
  const user = getCurrentUser(req);
  if (!user) {
    sendError(res, 'Authentication required.', 401, { code: 'AUTH_REQUIRED' });
    return;
  }

  const uuid = String(req.params.uuid || '').trim();
  if (!isValidCanvasUuid(uuid)) {
    sendError(res, 'Invalid canvas identifier.', 400, { code: 'INVALID_CANVAS_UUID' });
    return;
  }

  const file = req.file;
  if (!file || !file.buffer) {
    sendError(res, 'Logo image file is required.', 400, { code: 'FILE_REQUIRED' });
    return;
  }

  const x = Number(req.body?.x);
  const y = Number(req.body?.y);
  const width = Number(req.body?.width);
  const height = Number(req.body?.height);

  let parsedPixels: unknown;
  try {
    parsedPixels = typeof req.body?.pixels === 'string' ? JSON.parse(req.body.pixels) : req.body?.pixels;
  } catch {
    sendError(res, 'Invalid pixels payload.', 400, { code: 'INVALID_PIXELS_JSON' });
    return;
  }

  try {
    const result = await createCanvasPlacementIntent({
      canvasUuid: uuid,
      fileBuffer: file.buffer,
      ipAddress: getClientIp(req),
      linkUrl: req.body?.linkUrl,
      originalName: file.originalname || 'logo',
      pixels: parsedPixels,
      rect: { height, width, x, y },
      title: req.body?.title,
      userEmail: user.email,
      userId: user.id,
    });

    sendSuccess(res, result);
  } catch (err: any) {
    if (err instanceof FileSanitizationError) {
      sendError(res, err.message, 400, { code: err.code });
      return;
    }
    if (err instanceof ContentModerationError) {
      sendError(res, err.message, err.statusCode, { code: err.code });
      return;
    }
    if (err instanceof CanvasPlacementError) {
      sendError(res, err.message, err.statusCode, { code: err.code });
      return;
    }
    logger.app.error('[Canvas] Error creating placement intent:', err);
    sendError(res, 'Failed to initialize canvas space purchase.', 500, { code: 'PLACEMENT_INTENT_ERROR' });
  }
}

async function confirmCanvasPlacementHandler(req: Request, res: Response): Promise<void> {
  const user = getCurrentUser(req);
  if (!user) {
    sendError(res, 'Authentication required.', 401, { code: 'AUTH_REQUIRED' });
    return;
  }

  const uuid = String(req.params.uuid || '').trim();
  if (!isValidCanvasUuid(uuid)) {
    sendError(res, 'Invalid canvas identifier.', 400, { code: 'INVALID_CANVAS_UUID' });
    return;
  }

  const paymentIntentId = typeof req.body?.paymentIntentId === 'string' ? req.body.paymentIntentId.trim() : '';
  const placementUuid = typeof req.body?.placementUuid === 'string' ? req.body.placementUuid.trim() : '';

  if (!paymentIntentId || !placementUuid || !isValidCanvasUuid(placementUuid)) {
    sendError(res, 'Valid paymentIntentId and placementUuid are required.', 400, { code: 'INVALID_CONFIRM_PARAMS' });
    return;
  }

  try {
    const result = await confirmCanvasPlacementPayment({
      canvasUuid: uuid,
      paymentIntentId,
      placementUuid,
      userId: user.id,
    });
    sendSuccess(res, result);
  } catch (err: any) {
    if (err instanceof CanvasPlacementError) {
      sendError(res, err.message, err.statusCode, { code: err.code });
      return;
    }
    logger.app.error('[Canvas] Error confirming placement payment:', err);
    sendError(res, 'Failed to confirm canvas space purchase.', 500, { code: 'PLACEMENT_CONFIRM_ERROR' });
  }
}

async function recordCanvasPlacementEventHandler(req: Request, res: Response): Promise<void> {
  const placementUuid = String(req.params.placementUuid || '').trim();
  const eventType = String(req.body?.type || '').trim() as CanvasPlacementEventType;

  if (!isValidCanvasUuid(placementUuid)) {
    sendError(res, 'Invalid placement identifier.', 400, { code: 'INVALID_PLACEMENT_UUID' });
    return;
  }

  if (eventType !== 'hover' && eventType !== 'click' && eventType !== 'redirect') {
    sendError(res, 'Invalid canvas event type.', 400, { code: 'INVALID_EVENT_TYPE' });
    return;
  }

  await recordCanvasPlacementEvent(placementUuid, eventType);
  sendSuccess(res, { ok: true });
}

async function listMyDesignsHandler(req: Request, res: Response): Promise<void> {
  const user = getCurrentUser(req);
  if (!user) {
    sendError(res, 'Authentication required.', 401, { code: 'AUTH_REQUIRED' });
    return;
  }

  const result = await listUserCanvasDesigns(user.id);
  sendSuccess(res, result);
}

async function getMyDesignPreviewHandler(req: Request, res: Response): Promise<void> {
  const user = getCurrentUser(req);
  if (!user) {
    sendError(res, 'Authentication required.', 401, { code: 'AUTH_REQUIRED' });
    return;
  }

  const placementUuid = String(req.params.placementUuid || '').trim();
  if (!isValidCanvasUuid(placementUuid)) {
    sendError(res, 'Invalid design identifier.', 400, { code: 'INVALID_DESIGN_UUID' });
    return;
  }

  const png = await renderPlacementPreviewPngByUuid(placementUuid, user.id);
  if (!png) {
    sendError(res, 'Design not found.', 404, { code: 'DESIGN_NOT_FOUND' });
    return;
  }

  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.status(200).send(png);
}

async function deleteMyDesignsHandler(req: Request, res: Response): Promise<void> {
  const user = getCurrentUser(req);
  if (!user) {
    sendError(res, 'Authentication required.', 401, { code: 'AUTH_REQUIRED' });
    return;
  }

  try {
    const result = await deleteUserCanvasDesigns(user.id, req.body?.placementUuids);
    sendSuccess(res, result);
  } catch (err: any) {
    if (err instanceof CanvasPlacementError) {
      sendError(res, err.message, err.statusCode, { code: err.code });
      return;
    }
    logger.app.error('[Canvas] Error deleting user designs:', err);
    sendError(res, 'Failed to delete selected designs.', 500, { code: 'DESIGN_DELETE_ERROR' });
  }
}

async function updateMyDesignMetadataHandler(req: Request, res: Response): Promise<void> {
  const user = getCurrentUser(req);
  if (!user) {
    sendError(res, 'Authentication required.', 401, { code: 'AUTH_REQUIRED' });
    return;
  }

  const placementUuid = String(req.params.placementUuid || '').trim();

  try {
    const result = await updateUserCanvasDesignMetadata({
      ipAddress: getClientIp(req),
      linkUrl: req.body?.linkUrl,
      placementUuid,
      title: req.body?.title,
      userId: user.id,
    });
    sendSuccess(res, result);
  } catch (err: any) {
    if (err instanceof ContentModerationError) {
      sendError(res, err.message, err.statusCode, { code: err.code });
      return;
    }
    if (err instanceof CanvasPlacementError) {
      sendError(res, err.message, err.statusCode, { code: err.code });
      return;
    }
    logger.app.error('[Canvas] Error updating design metadata:', err);
    sendError(res, 'Failed to update design details.', 500, { code: 'DESIGN_UPDATE_ERROR' });
  }
}

async function cancelCanvasPlacementHandler(req: Request, res: Response): Promise<void> {
  const user = getCurrentUser(req);
  if (!user) {
    sendError(res, 'Authentication required.', 401, { code: 'AUTH_REQUIRED' });
    return;
  }

  const canvasUuid = String(req.params.uuid || '').trim();
  const placementUuid = String(req.params.placementUuid || '').trim();

  try {
    const result = await cancelCanvasPlacementIntent({
      canvasUuid,
      placementUuid,
      userId: user.id,
    });
    sendSuccess(res, result);
  } catch (err: any) {
    if (err instanceof CanvasPlacementError) {
      sendError(res, err.message, err.statusCode, { code: err.code });
      return;
    }
    logger.app.error('[Canvas] Error cancelling placement intent:', err);
    sendError(res, 'Failed to cancel placement reservation.', 500, { code: 'PLACEMENT_CANCEL_ERROR' });
  }
}

async function exportMyDesignsPdfHandler(req: Request, res: Response): Promise<void> {
  const user = getCurrentUser(req);
  if (!user) {
    sendError(res, 'Authentication required.', 401, { code: 'AUTH_REQUIRED' });
    return;
  }

  try {
    const pdfBuffer = await generateUserDesignsAnalyticsPdf({
      labels: req.body?.labels,
      placementUuids: req.body?.placementUuids,
      userId: user.id,
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="boardstack-estadisticas-disenos.pdf"');
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).send(pdfBuffer);
  } catch (err: any) {
    if (err instanceof CanvasPlacementError) {
      sendError(res, err.message, err.statusCode, { code: err.code });
      return;
    }
    logger.app.error('[Canvas] Error generating analytics PDF report:', err);
    sendError(res, 'Failed to export analytics PDF.', 500, { code: 'DESIGN_PDF_ERROR' });
  }
}

export {
  cancelCanvasPlacementHandler,
  confirmCanvasPlacementHandler,
  createCanvasPlacementIntentHandler,
  deleteMyDesignsHandler,
  exportMyDesignsPdfHandler,
  getCanvasByUuidHandler,
  getCanvasPreviewHandler,
  getMyDesignPreviewHandler,
  listCanvasesHandler,
  listMyDesignsHandler,
  recordCanvasPlacementEventHandler,
  updateMyDesignMetadataHandler
};
