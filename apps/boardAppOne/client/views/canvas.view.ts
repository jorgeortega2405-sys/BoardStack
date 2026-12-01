import { calculateCanvasPlacementPricing } from '../utils/canvas-pricing.util.js';
import type { CanvasDetailResponse, CanvasPixel, CanvasPlacementPublic } from '../types/canvas.types.js';
import { currentUser, getApi, onAuthChange, postApi } from '../services/api.service.js';
import { escapeHtml, registerViewCleanup } from '../utils/dom.util.js';
import { i18n } from '../i18n/i18n.service.js';
import { layoutNav } from '../components/layout-nav.component.js';
import { openCanvasCheckoutModal } from '../components/canvas-checkout-modal.component.js';
import { openModal } from '../components/modal.component.js';
import { renderIcons } from '../services/icon.service.js';
import { showToast } from '../services/toast.service.js';

type ResizeCorner = 'ne' | 'nw' | 'se' | 'sw';

const MAX_PLACEMENT_PIXELS = 100000;

interface DraftPlacement {
  file: File;
  fileName: string;
  height: number;
  img: HTMLImageElement;
  isInvalidLink: boolean;
  isOutOfBounds: boolean;
  linkUrl: string;
  overlapCount: number;
  overlapKeys: Set<string>;
  pixels: CanvasPixel[];
  title: string;
  width: number;
  x: number;
  y: number;
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = (hex || '#FFFFFF').replace('#', '').trim();
  if (/^[0-9a-f]{6}$/i.test(clean)) {
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  }
  return [255, 255, 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0').toUpperCase();
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function isValidOptionalWebUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    const isHttp = parsed.protocol === 'http:' || parsed.protocol === 'https:';
    const hasValidHost = Boolean(parsed.hostname) && (parsed.hostname.includes('.') || parsed.hostname === 'localhost');
    return isHttp && hasValidHost && parsed.href.length <= 512;
  } catch {
    return false;
  }
}

function formatDisplayHost(urlStr: string): string {
  try {
    const parsed = new URL(urlStr);
    return parsed.hostname.replace(/^www\./i, '');
  } catch {
    return urlStr;
  }
}

async function createCanvasView(uuid: string, navigate?: (path: string) => void): Promise<HTMLElement> {
  const container = document.createElement('div');
  container.className = 'component-container component-container--viewport';
  container.setAttribute('data-ref', 'canvas-viewport');

  const loadingEl = document.createElement('div');
  loadingEl.className = 'component-empty-state';
  loadingEl.setAttribute('data-ref', 'canvas-loading');
  loadingEl.textContent = i18n.t('canvas.loading');
  container.appendChild(loadingEl);

  const renderErrorState = (messageKey: string) => {
    container.innerHTML = `
      <div class="component-empty-state" data-ref="canvas-error-state">
        <span data-ref="canvas-error-text">${i18n.t(messageKey)}</span>
        <button type="button" class="component-button component-button--h34 component-button--black" data-ref="btn-canvas-back-home">
          ${i18n.t('canvas.back_home')}
        </button>
      </div>
    `;
    const backBtn = container.querySelector<HTMLButtonElement>('[data-ref="btn-canvas-back-home"]');
    backBtn?.addEventListener('click', () => {
      if (navigate) {
        void navigate('/');
      } else {
        window.location.href = '/';
      }
    });
  };

  let res: CanvasDetailResponse;
  try {
    res = await getApi<CanvasDetailResponse>(
      `/api/canvases/${encodeURIComponent(uuid)}?lang=${encodeURIComponent(i18n.getLanguage())}`
    );
  } catch {
    renderErrorState('canvas.load_error');
    return container;
  }

  if (!res.ok || !res.canvas) {
    renderErrorState('canvas.not_found');
    return container;
  }

  const canvasData = res.canvas;
  const pixels = res.pixels || [];
  const placements = res.placements || [];
  const pricePerPixelCents = Number(canvasData.price_per_pixel_cents) || 50;
  const bgRgb = parseHexRgb('#FFFFFF');
  document.title = `${canvasData.name} - ${i18n.t('seo.title_suffix')}`;

  container.innerHTML = '';

  const canvasEl = document.createElement('canvas');
  canvasEl.className = 'component-viewport-canvas';
  canvasEl.setAttribute('data-ref', 'pixel-canvas');

  const nameOverlay = document.createElement('div');
  nameOverlay.className = 'component-viewport-overlay component-viewport-overlay--top-left';
  nameOverlay.setAttribute('data-ref', 'canvas-name-overlay');

  const nameBadge = document.createElement('span');
  nameBadge.className = 'component-badge component-badge--dark-translucent';
  nameBadge.setAttribute('data-ref', 'canvas-name-badge');
  nameBadge.textContent = canvasData.name;
  nameOverlay.appendChild(nameBadge);

  if (canvasData.is_closed) {
    const closedBadge = document.createElement('span');
    closedBadge.className = 'component-badge component-badge--dark-translucent';
    closedBadge.setAttribute('data-ref', 'canvas-closed-badge');
    closedBadge.textContent = i18n.t('canvas.closed_badge');
    nameOverlay.appendChild(closedBadge);
  }

  const coordsOverlay = document.createElement('div');
  coordsOverlay.className = 'component-viewport-overlay component-viewport-overlay--top-right';
  coordsOverlay.setAttribute('data-ref', 'canvas-coords-overlay');

  const coordsBadge = document.createElement('span');
  coordsBadge.className = 'component-badge component-badge--dark-translucent component-badge--mono';
  coordsBadge.setAttribute('data-ref', 'canvas-coords-badge');
  coordsBadge.textContent = i18n.t('canvas.coords_empty');
  coordsOverlay.appendChild(coordsBadge);

  const downloadBtn = document.createElement('button');
  downloadBtn.type = 'button';
  downloadBtn.className = 'component-badge-btn component-badge-btn--dark-translucent';
  downloadBtn.setAttribute('data-ref', 'btn-canvas-download');
  downloadBtn.setAttribute('data-tooltip', i18n.t('canvas.download_image'));
  downloadBtn.setAttribute('aria-label', i18n.t('canvas.download_image'));
  downloadBtn.innerHTML = '<svg class="component-icon" aria-hidden="true"><use href="/icons.svg#download"></use></svg>';
  coordsOverlay.appendChild(downloadBtn);
  renderIcons(coordsOverlay);

  const logoTooltip = document.createElement('div');
  logoTooltip.className = 'component-viewport-tooltip is-hidden';
  logoTooltip.setAttribute('data-ref', 'canvas-logo-tooltip');

  const logoTooltipTitle = document.createElement('span');
  logoTooltipTitle.className = 'component-viewport-tooltip__title';
  logoTooltipTitle.setAttribute('data-ref', 'canvas-logo-tooltip-title');

  const logoTooltipLink = document.createElement('span');
  logoTooltipLink.className = 'component-viewport-tooltip__link';
  logoTooltipLink.setAttribute('data-ref', 'canvas-logo-tooltip-link');

  logoTooltip.appendChild(logoTooltipTitle);
  logoTooltip.appendChild(logoTooltipLink);

  container.appendChild(canvasEl);
  container.appendChild(nameOverlay);
  container.appendChild(coordsOverlay);
  container.appendChild(logoTooltip);

  const ctx = canvasEl.getContext('2d');
  if (!ctx) {
    renderErrorState('canvas.load_error');
    return container;
  }

  const boardWidth = Math.max(1, Math.floor(Number(canvasData.width) || 100));
  const boardHeight = Math.max(1, Math.floor(Number(canvasData.height) || 100));

  const placementsById = new Map<number, CanvasPlacementPublic>();
  for (const pl of placements) {
    placementsById.set(Number(pl.id), pl);
  }

  const occupiedPixels = new Set<string>();
  const pixelPlacementMap = new Map<string, number>();
  const offscreenCanvas = document.createElement('canvas');
  offscreenCanvas.width = boardWidth;
  offscreenCanvas.height = boardHeight;
  const offscreenCtx = offscreenCanvas.getContext('2d');

  downloadBtn.addEventListener('click', () => {
    const maxDim = Math.max(boardWidth, boardHeight);
    const exportScale = Math.max(1, Math.min(20, Math.floor(1200 / maxDim)));
    const exportCanvas = document.createElement('canvas');
    exportCanvas.width = boardWidth * exportScale;
    exportCanvas.height = boardHeight * exportScale;
    const exportCtx = exportCanvas.getContext('2d');
    if (!exportCtx) return;

    exportCtx.imageSmoothingEnabled = false;
    exportCtx.fillStyle = '#FFFFFF';
    exportCtx.fillRect(0, 0, exportCanvas.width, exportCanvas.height);
    exportCtx.drawImage(offscreenCanvas, 0, 0, exportCanvas.width, exportCanvas.height);

    exportCanvas.toBlob((blob) => {
      if (!blob) return;
      const blobUrl = URL.createObjectURL(blob);
      const safeName = (canvasData.name || 'lienzo')
        .toLowerCase()
        .replace(/[^a-z0-9-_]+/gi, '-')
        .replace(/^-+|-+$/g, '') || 'lienzo';
      const anchor = document.createElement('a');
      anchor.href = blobUrl;
      anchor.download = `${safeName}.png`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      showToast(i18n.t('canvas.download_success'), 'success');
    }, 'image/png');
  });

  if (offscreenCtx) {
    offscreenCtx.clearRect(0, 0, boardWidth, boardHeight);

    for (const pixel of pixels) {
      if (
        Number.isInteger(pixel.x) &&
        Number.isInteger(pixel.y) &&
        pixel.x >= 0 &&
        pixel.x < boardWidth &&
        pixel.y >= 0 &&
        pixel.y < boardHeight
      ) {
        offscreenCtx.fillStyle = pixel.color;
        offscreenCtx.fillRect(pixel.x, pixel.y, 1, 1);
        const key = `${pixel.x},${pixel.y}`;
        occupiedPixels.add(key);
        if (pixel.placement_id) {
          pixelPlacementMap.set(key, Number(pixel.placement_id));
        }
      }
    }
  }

  const rasterCanvas = document.createElement('canvas');
  const rasterCtx = rasterCanvas.getContext('2d', { willReadFrequently: true });

  const maxScale = 64;
  let minScale = 0.2;
  let scale = 1;
  let offsetX = 0;
  let offsetY = 0;
  let viewportWidth = 0;
  let viewportHeight = 0;
  let dpr = Math.min(window.devicePixelRatio || 1, 3);
  let initialized = false;
  let rafId: number | null = null;
  let interactionMode: 'idle' | 'move' | 'pan' | 'resize' = 'idle';
  let activePointerId: number | null = null;
  let lastPointerX = 0;
  let lastPointerY = 0;
  let dragStartWorldX = 0;
  let dragStartWorldY = 0;
  let dragOrigX = 0;
  let dragOrigY = 0;
  let resizeCorner: ResizeCorner | null = null;
  let resizeAnchorX = 0;
  let resizeAnchorY = 0;
  let clickCandidate: { clientX: number; clientY: number; pointerId: number } | null = null;
  let hoveredPixel: { x: number; y: number } | null = null;
  let draft: DraftPlacement | null = null;

  const syncDrawerState = () => {
    if (!draft) {
      layoutNav.updateCanvasDrawerState(null);
      return;
    }

    const pricing = calculateCanvasPlacementPricing(draft.pixels.length, pricePerPixelCents);

    const isOverPixelLimit = draft.pixels.length > MAX_PLACEMENT_PIXELS;

    layoutNav.updateCanvasDrawerState({
      amountCents: pricing.amountCents,
      canBuy: draft.pixels.length > 0 && draft.overlapCount === 0 && !draft.isOutOfBounds && !draft.isInvalidLink && !isOverPixelLimit,
      discountCents: pricing.discountCents,
      discountPercent: pricing.discountPercent,
      effectivePricePerPixelCents: pricing.effectivePricePerPixelCents,
      fileName: draft.fileName,
      height: draft.height,
      isAuthenticated: Boolean(currentUser),
      isInvalidLink: draft.isInvalidLink,
      isOutOfBounds: draft.isOutOfBounds,
      isOverPixelLimit,
      linkUrl: draft.linkUrl,
      maxPixels: MAX_PLACEMENT_PIXELS,
      overlapCount: draft.overlapCount,
      pixelCount: draft.pixels.length,
      pricePerPixelCents: pricing.pricePerPixelCents,
      subtotalCents: pricing.subtotalCents,
      title: draft.title,
      width: draft.width,
      x: draft.x,
      y: draft.y,
    });
  };

  const computeDraftState = () => {
    if (!draft) {
      syncDrawerState();
      return;
    }

    const overlapKeys = new Set<string>();
    const isOutOfBounds =
      draft.x < 0 ||
      draft.y < 0 ||
      draft.x + draft.width > boardWidth ||
      draft.y + draft.height > boardHeight;

    for (const px of draft.pixels) {
      const worldX = draft.x + px.x;
      const worldY = draft.y + px.y;
      if (occupiedPixels.has(`${worldX},${worldY}`)) {
        overlapKeys.add(`${worldX},${worldY}`);
      }
    }

    draft.overlapKeys = overlapKeys;
    draft.overlapCount = overlapKeys.size;
    draft.isOutOfBounds = isOutOfBounds;
    draft.isInvalidLink = !isValidOptionalWebUrl(draft.linkUrl);
    syncDrawerState();
  };

  const rasterizeDraft = () => {
    if (!draft || !rasterCtx) return;

    rasterCanvas.width = draft.width;
    rasterCanvas.height = draft.height;
    rasterCtx.clearRect(0, 0, draft.width, draft.height);
    rasterCtx.imageSmoothingEnabled = true;
    rasterCtx.imageSmoothingQuality = 'high';
    rasterCtx.drawImage(draft.img, 0, 0, draft.width, draft.height);

    const imageData = rasterCtx.getImageData(0, 0, draft.width, draft.height);
    const data = imageData.data;
    const nextPixels: CanvasPixel[] = [];

    for (let py = 0; py < draft.height; py += 1) {
      for (let px = 0; px < draft.width; px += 1) {
        const idx = (py * draft.width + px) * 4;
        const alpha = data[idx + 3];
        if (alpha < 128) continue;

        let r = data[idx];
        let g = data[idx + 1];
        let b = data[idx + 2];

        if (alpha < 255) {
          const a = alpha / 255;
          r = r * a + bgRgb[0] * (1 - a);
          g = g * a + bgRgb[1] * (1 - a);
          b = b * a + bgRgb[2] * (1 - a);
        }

        nextPixels.push({
          color: rgbToHex(r, g, b),
          x: px,
          y: py,
        });
      }
    }

    draft.pixels = nextPixels;
    computeDraftState();
  };

  const getDraftHandleHit = (clientX: number, clientY: number): ResizeCorner | null => {
    if (!draft) return null;
    const rect = canvasEl.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;

    const left = offsetX + draft.x * scale;
    const top = offsetY + draft.y * scale;
    const right = offsetX + (draft.x + draft.width) * scale;
    const bottom = offsetY + (draft.y + draft.height) * scale;
    const threshold = 10;

    const corners: Array<{ corner: ResizeCorner; hx: number; hy: number }> = [
      { corner: 'nw', hx: left, hy: top },
      { corner: 'ne', hx: right, hy: top },
      { corner: 'sw', hx: left, hy: bottom },
      { corner: 'se', hx: right, hy: bottom },
    ];

    for (const item of corners) {
      if (Math.abs(px - item.hx) <= threshold && Math.abs(py - item.hy) <= threshold) {
        return item.corner;
      }
    }

    return null;
  };

  const isInsideDraftBox = (clientX: number, clientY: number): boolean => {
    if (!draft) return false;
    const rect = canvasEl.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    const left = offsetX + draft.x * scale;
    const top = offsetY + draft.y * scale;
    const right = offsetX + (draft.x + draft.width) * scale;
    const bottom = offsetY + (draft.y + draft.height) * scale;
    return px >= left && px <= right && py >= top && py <= bottom;
  };

  const getPlacementAtCoords = (x: number, y: number): CanvasPlacementPublic | null => {
    const placementId = pixelPlacementMap.get(`${x},${y}`);
    if (!placementId) return null;
    return placementsById.get(placementId) || null;
  };

  let lastHoveredPlacementId: number | null = null;
  const lastHoverSentAt = new Map<number, number>();
  const HOVER_THROTTLE_MS = 10000;

  const trackPlacementEvent = (placementUuid: string, type: 'click' | 'hover' | 'redirect') => {
    void postApi(`/api/canvases/placements/${encodeURIComponent(placementUuid)}/event`, { type }).catch(() => {});
  };

  const hideLogoTooltip = () => {
    logoTooltip.classList.add('is-hidden');
    canvasEl.classList.remove('is-link-ready');
  };

  const updateLogoTooltip = (clientX: number, clientY: number, shiftHeld = false) => {
    if (interactionMode !== 'idle' || shiftHeld || hoveredPixel === null || isInsideDraftBox(clientX, clientY)) {
      lastHoveredPlacementId = null;
      hideLogoTooltip();
      return;
    }

    const placement = getPlacementAtCoords(hoveredPixel.x, hoveredPixel.y);
    if (!placement) {
      lastHoveredPlacementId = null;
      hideLogoTooltip();
      return;
    }

    if (placement.id !== lastHoveredPlacementId) {
      lastHoveredPlacementId = placement.id;
      const now = Date.now();
      const prev = lastHoverSentAt.get(placement.id) || 0;
      if (now - prev >= HOVER_THROTTLE_MS) {
        lastHoverSentAt.set(placement.id, now);
        trackPlacementEvent(placement.uuid, 'hover');
      }
    }

    if (!placement.title && !placement.link_url) {
      hideLogoTooltip();
      return;
    }

    const hasLink = Boolean(placement.link_url);
    canvasEl.classList.toggle('is-link-ready', hasLink);

    const displayHost = placement.link_url ? formatDisplayHost(placement.link_url) : '';
    logoTooltipTitle.textContent = placement.title || displayHost;

    if (placement.title && displayHost) {
      logoTooltipLink.textContent = displayHost;
      logoTooltipLink.classList.remove('is-hidden');
    } else {
      logoTooltipLink.textContent = '';
      logoTooltipLink.classList.add('is-hidden');
    }

    logoTooltip.classList.remove('is-hidden');

    const rect = container.getBoundingClientRect();
    const relX = clientX - rect.left;
    const relY = clientY - rect.top;
    const tipWidth = logoTooltip.offsetWidth || 160;
    const tipHeight = logoTooltip.offsetHeight || 40;

    const left = Math.max(8, Math.min(viewportWidth - tipWidth - 8, relX + 14));
    const top = relY + tipHeight + 20 > viewportHeight
      ? Math.max(8, relY - tipHeight - 10)
      : Math.max(8, relY + 14);

    logoTooltip.style.left = `${left}px`;
    logoTooltip.style.top = `${top}px`;
  };

  const updateCursorForPointer = (clientX: number, clientY: number, shiftHeld = false) => {
    canvasEl.classList.remove('is-move-ready', 'is-resize-nwse', 'is-resize-nesw');
    if (interactionMode === 'pan' || shiftHeld) return;

    const corner = getDraftHandleHit(clientX, clientY);
    if (corner === 'nw' || corner === 'se') {
      canvasEl.classList.add('is-resize-nwse');
      return;
    }
    if (corner === 'ne' || corner === 'sw') {
      canvasEl.classList.add('is-resize-nesw');
      return;
    }
    if (isInsideDraftBox(clientX, clientY)) {
      canvasEl.classList.add('is-move-ready');
    }
  };

  const openExternalLinkModal = (placement: CanvasPlacementPublic) => {
    const targetUrl = placement.link_url || '';
    if (!/^https?:\/\//i.test(targetUrl)) return;

    const titleRow = placement.title
      ? `
        <div class="component-modal-summary__row" data-ref="external-link-row-title">
          <span class="component-modal-summary__label">${escapeHtml(i18n.t('canvas.title_label'))}</span>
          <span class="component-modal-summary__value">${escapeHtml(placement.title)}</span>
        </div>
      `
      : '';

    const bodyHtml = `
      <div class="component-modal-summary" data-ref="external-link-summary">
        ${titleRow}
        <div class="component-modal-summary__row" data-ref="external-link-row-url">
          <span class="component-modal-summary__label">${escapeHtml(i18n.t('canvas.external_link_destination'))}</span>
          <span class="component-modal-summary__value component-modal-summary__value--url">${escapeHtml(targetUrl)}</span>
        </div>
      </div>
    `;

    openModal({
      bodyHtml,
      cancelText: i18n.t('common.cancel'),
      confirmClass: 'component-button--black',
      confirmText: i18n.t('canvas.external_link_confirm'),
      description: i18n.t('canvas.external_link_desc'),
      onConfirm: () => {
        trackPlacementEvent(placement.uuid, 'redirect');
        window.open(targetUrl, '_blank', 'noopener,noreferrer');
        return true;
      },
      showCancel: true,
      showConfirm: true,
      size: 'sm',
      title: i18n.t('canvas.external_link_title'),
    });
  };

  const draw = () => {
    rafId = null;
    if (viewportWidth <= 0 || viewportHeight <= 0) return;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);

    ctx.imageSmoothingEnabled = false;
    const drawW = boardWidth * scale;
    const drawH = boardHeight * scale;
    const bx = Math.round(offsetX * dpr);
    const by = Math.round(offsetY * dpr);
    const bw = Math.max(1, Math.round((offsetX + drawW) * dpr) - bx);
    const bh = Math.max(1, Math.round((offsetY + drawH) * dpr) - by);

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(bx, by, bw, bh);

    if (scale >= 6) {
      const startCol = Math.max(0, Math.floor(-offsetX / scale));
      const endCol = Math.min(boardWidth, Math.ceil((viewportWidth - offsetX) / scale));
      const startRow = Math.max(0, Math.floor(-offsetY / scale));
      const endRow = Math.min(boardHeight, Math.ceil((viewportHeight - offsetY) / scale));

      const minY = Math.max(0, by);
      const maxY = Math.min(canvasEl.height, by + bh);
      const minX = Math.max(0, bx);
      const maxX = Math.min(canvasEl.width, bx + bw);

      ctx.strokeStyle = '#e2e8f0';
      ctx.lineWidth = 1;
      ctx.beginPath();

      for (let col = startCol; col <= endCol; col += 1) {
        const lineX = Math.round((offsetX + col * scale) * dpr) + 0.5;
        ctx.moveTo(lineX, minY);
        ctx.lineTo(lineX, maxY);
      }

      for (let row = startRow; row <= endRow; row += 1) {
        const lineY = Math.round((offsetY + row * scale) * dpr) + 0.5;
        ctx.moveTo(minX, lineY);
        ctx.lineTo(maxX, lineY);
      }

      ctx.stroke();
    }

    ctx.drawImage(offscreenCanvas, bx, by, bw, bh);

    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1;
    ctx.strokeRect(bx - 0.5, by - 0.5, bw + 1, bh + 1);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    if (draft !== null) {
      for (const px of draft.pixels) {
        const worldX = draft.x + px.x;
        const worldY = draft.y + px.y;
        const x0 = Math.round(offsetX + worldX * scale);
        const x1 = Math.round(offsetX + (worldX + 1) * scale);
        const y0 = Math.round(offsetY + worldY * scale);
        const y1 = Math.round(offsetY + (worldY + 1) * scale);
        const pw = Math.max(1, x1 - x0);
        const ph = Math.max(1, y1 - y0);

        ctx.fillStyle = px.color;
        ctx.fillRect(x0, y0, pw, ph);

        if (draft.overlapKeys.has(`${worldX},${worldY}`)) {
          ctx.fillStyle = 'rgba(239, 68, 68, 0.65)';
          ctx.fillRect(x0, y0, pw, ph);
        }
      }

      const bx = Math.round(offsetX + draft.x * scale);
      const by = Math.round(offsetY + draft.y * scale);
      const bx2 = Math.round(offsetX + (draft.x + draft.width) * scale);
      const by2 = Math.round(offsetY + (draft.y + draft.height) * scale);
      const bw = Math.max(1, bx2 - bx);
      const bh = Math.max(1, by2 - by);

      const hasConflict = draft.overlapCount > 0 || draft.isOutOfBounds;
      ctx.strokeStyle = hasConflict ? '#ef4444' : '#000000';
      ctx.lineWidth = 2;
      ctx.strokeRect(bx, by, bw, bh);

      const handleSize = 8;
      const halfHandle = handleSize / 2;
      const corners = [
        [bx, by],
        [bx2, by],
        [bx, by2],
        [bx2, by2],
      ];

      for (const [cx, cy] of corners) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(cx - halfHandle, cy - halfHandle, handleSize, handleSize);
        ctx.strokeStyle = hasConflict ? '#ef4444' : '#000000';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(cx - halfHandle, cy - halfHandle, handleSize, handleSize);
      }

      const labelText = `${draft.width} × ${draft.height} px · (${draft.x}, ${draft.y})`;
      ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
      const textMetrics = ctx.measureText(labelText);
      const pillW = Math.ceil(textMetrics.width) + 16;
      const pillH = 22;
      const pillX = Math.max(8, Math.min(viewportWidth - pillW - 8, bx));
      const pillY = by - pillH - 8 >= 52 ? by - pillH - 8 : by2 + 8;

      ctx.fillStyle = hasConflict ? 'rgba(185, 28, 28, 0.72)' : 'rgba(0, 0, 0, 0.45)';
      ctx.beginPath();
      ctx.roundRect(pillX, pillY, pillW, pillH, 999);
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'middle';
      ctx.fillText(labelText, pillX + 8, pillY + pillH / 2);
    }

    if (hoveredPixel !== null && interactionMode === 'idle') {
      const x0 = Math.round(offsetX + hoveredPixel.x * scale);
      const x1 = Math.round(offsetX + (hoveredPixel.x + 1) * scale);
      const y0 = Math.round(offsetY + hoveredPixel.y * scale);
      const y1 = Math.round(offsetY + (hoveredPixel.y + 1) * scale);
      const pixelW = Math.max(1, x1 - x0);
      const pixelH = Math.max(1, y1 - y0);

      ctx.strokeStyle = '#000000';
      if (scale >= 12) {
        ctx.lineWidth = 2;
        ctx.strokeRect(x0, y0, pixelW, pixelH);
      } else {
        ctx.lineWidth = 1;
        ctx.strokeRect(x0 + 0.5, y0 + 0.5, pixelW, pixelH);
      }
    }
  };

  const scheduleDraw = () => {
    if (rafId !== null) return;
    rafId = window.requestAnimationFrame(draw);
  };

  const updateHoveredPixel = (clientX: number, clientY: number) => {
    if (!initialized) return;
    const rect = canvasEl.getBoundingClientRect();
    const worldX = Math.floor((clientX - rect.left - offsetX) / scale);
    const worldY = Math.floor((clientY - rect.top - offsetY) / scale);
    const isInside = worldX >= 0 && worldX < boardWidth && worldY >= 0 && worldY < boardHeight;
    const nextPixel = isInside ? { x: worldX, y: worldY } : null;

    if (
      (hoveredPixel === null && nextPixel === null) ||
      (hoveredPixel !== null && nextPixel !== null && hoveredPixel.x === nextPixel.x && hoveredPixel.y === nextPixel.y)
    ) {
      return;
    }

    hoveredPixel = nextPixel;
    coordsBadge.textContent = nextPixel
      ? i18n.t('canvas.coords', { x: nextPixel.x, y: nextPixel.y })
      : i18n.t('canvas.coords_empty');
    scheduleDraw();
  };

  const updateViewportSize = () => {
    const rect = container.getBoundingClientRect();
    const nextWidth = Math.floor(rect.width);
    const nextHeight = Math.floor(rect.height);
    if (nextWidth <= 0 || nextHeight <= 0) return;

    dpr = Math.min(window.devicePixelRatio || 1, 3);
    viewportWidth = nextWidth;
    viewportHeight = nextHeight;

    canvasEl.width = Math.max(1, Math.floor(viewportWidth * dpr));
    canvasEl.height = Math.max(1, Math.floor(viewportHeight * dpr));

    if (!initialized) {
      const fitScale = Math.min(
        (viewportWidth * 0.85) / boardWidth,
        (viewportHeight * 0.85) / boardHeight
      );
      minScale = Math.max(0.2, Math.min(fitScale * 0.25, 1));
      scale = Math.max(minScale, Math.min(maxScale, fitScale));
      offsetX = (viewportWidth - boardWidth * scale) / 2;
      offsetY = (viewportHeight - boardHeight * scale) / 2;
      initialized = true;
    }

    scheduleDraw();
  };

  const resizeObserver = new ResizeObserver(() => {
    updateViewportSize();
  });
  resizeObserver.observe(container);

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    if (!initialized) return;

    const rect = canvasEl.getBoundingClientRect();
    const cursorX = e.clientX - rect.left;
    const cursorY = e.clientY - rect.top;

    const zoomFactor = Math.exp(-e.deltaY * 0.0015);
    const nextScale = Math.max(minScale, Math.min(maxScale, scale * zoomFactor));
    if (nextScale === scale) return;

    offsetX = cursorX - ((cursorX - offsetX) / scale) * nextScale;
    offsetY = cursorY - ((cursorY - offsetY) / scale) * nextScale;
    scale = nextScale;

    updateHoveredPixel(e.clientX, e.clientY);
    updateCursorForPointer(e.clientX, e.clientY, e.shiftKey);
    updateLogoTooltip(e.clientX, e.clientY, e.shiftKey);
    scheduleDraw();
  };

  const onPointerDown = (e: PointerEvent) => {
    const isShiftLeftClick = e.button === 0 && e.shiftKey;
    const isMiddleClick = e.button === 1;

    if (isShiftLeftClick || isMiddleClick) {
      e.preventDefault();
      clickCandidate = null;
      interactionMode = 'pan';
      activePointerId = e.pointerId;
      lastPointerX = e.clientX;
      lastPointerY = e.clientY;
      hideLogoTooltip();
      canvasEl.classList.add('is-panning');
      try {
        canvasEl.setPointerCapture(e.pointerId);
      } catch {}
      return;
    }

    if (e.button === 0 && draft !== null) {
      const hitCorner = getDraftHandleHit(e.clientX, e.clientY);
      if (hitCorner) {
        e.preventDefault();
        clickCandidate = null;
        interactionMode = 'resize';
        activePointerId = e.pointerId;
        resizeCorner = hitCorner;
        resizeAnchorX = hitCorner === 'nw' || hitCorner === 'sw' ? draft.x + draft.width : draft.x;
        resizeAnchorY = hitCorner === 'nw' || hitCorner === 'ne' ? draft.y + draft.height : draft.y;
        hideLogoTooltip();
        try {
          canvasEl.setPointerCapture(e.pointerId);
        } catch {}
        return;
      }

      if (isInsideDraftBox(e.clientX, e.clientY)) {
        e.preventDefault();
        clickCandidate = null;
        const rect = canvasEl.getBoundingClientRect();
        interactionMode = 'move';
        activePointerId = e.pointerId;
        dragStartWorldX = (e.clientX - rect.left - offsetX) / scale;
        dragStartWorldY = (e.clientY - rect.top - offsetY) / scale;
        dragOrigX = draft.x;
        dragOrigY = draft.y;
        hideLogoTooltip();
        try {
          canvasEl.setPointerCapture(e.pointerId);
        } catch {}
        return;
      }
    }

    if (e.button === 0) {
      clickCandidate = {
        clientX: e.clientX,
        clientY: e.clientY,
        pointerId: e.pointerId,
      };
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    if (clickCandidate && e.pointerId === clickCandidate.pointerId) {
      if (Math.hypot(e.clientX - clickCandidate.clientX, e.clientY - clickCandidate.clientY) >= 6) {
        clickCandidate = null;
      }
    }

    if (interactionMode === 'pan' && e.pointerId === activePointerId) {
      const dx = e.clientX - lastPointerX;
      const dy = e.clientY - lastPointerY;
      lastPointerX = e.clientX;
      lastPointerY = e.clientY;

      offsetX += dx;
      offsetY += dy;

      updateHoveredPixel(e.clientX, e.clientY);
      scheduleDraw();
      return;
    }

    if (interactionMode === 'move' && e.pointerId === activePointerId && draft !== null) {
      const rect = canvasEl.getBoundingClientRect();
      const currWorldX = (e.clientX - rect.left - offsetX) / scale;
      const currWorldY = (e.clientY - rect.top - offsetY) / scale;
      const deltaX = Math.round(currWorldX - dragStartWorldX);
      const deltaY = Math.round(currWorldY - dragStartWorldY);
      const nextX = Math.max(0, Math.min(boardWidth - draft.width, dragOrigX + deltaX));
      const nextY = Math.max(0, Math.min(boardHeight - draft.height, dragOrigY + deltaY));

      if (nextX !== draft.x || nextY !== draft.y) {
        draft.x = nextX;
        draft.y = nextY;
        computeDraftState();
        scheduleDraw();
      }
      updateHoveredPixel(e.clientX, e.clientY);
      return;
    }

    if (interactionMode === 'resize' && e.pointerId === activePointerId && draft !== null && resizeCorner !== null) {
      const rect = canvasEl.getBoundingClientRect();
      const snappedX = Math.max(0, Math.min(boardWidth, Math.round((e.clientX - rect.left - offsetX) / scale)));
      const snappedY = Math.max(0, Math.min(boardHeight, Math.round((e.clientY - rect.top - offsetY) / scale)));

      let nextX = draft.x;
      let nextY = draft.y;
      let nextW = draft.width;
      let nextH = draft.height;

      if (resizeCorner === 'nw' || resizeCorner === 'sw') {
        const clampedLeft = Math.min(snappedX, resizeAnchorX - 1);
        nextX = Math.max(0, clampedLeft);
        nextW = resizeAnchorX - nextX;
      } else {
        const clampedRight = Math.max(snappedX, resizeAnchorX + 1);
        nextX = resizeAnchorX;
        nextW = Math.min(boardWidth - resizeAnchorX, clampedRight - resizeAnchorX);
      }

      if (resizeCorner === 'nw' || resizeCorner === 'ne') {
        const clampedTop = Math.min(snappedY, resizeAnchorY - 1);
        nextY = Math.max(0, clampedTop);
        nextH = resizeAnchorY - nextY;
      } else {
        const clampedBottom = Math.max(snappedY, resizeAnchorY + 1);
        nextY = resizeAnchorY;
        nextH = Math.min(boardHeight - resizeAnchorY, clampedBottom - resizeAnchorY);
      }

      if (nextX !== draft.x || nextY !== draft.y || nextW !== draft.width || nextH !== draft.height) {
        draft.x = nextX;
        draft.y = nextY;
        draft.width = Math.max(1, nextW);
        draft.height = Math.max(1, nextH);
        rasterizeDraft();
        scheduleDraw();
      }
      updateHoveredPixel(e.clientX, e.clientY);
      return;
    }

    updateCursorForPointer(e.clientX, e.clientY, e.shiftKey);
    updateHoveredPixel(e.clientX, e.clientY);
    updateLogoTooltip(e.clientX, e.clientY, e.shiftKey);
  };

  const onPointerLeave = () => {
    clickCandidate = null;
    if (hoveredPixel !== null) {
      hoveredPixel = null;
      coordsBadge.textContent = i18n.t('canvas.coords_empty');
      scheduleDraw();
    }
    lastHoveredPlacementId = null;
    hideLogoTooltip();
    canvasEl.classList.remove('is-move-ready', 'is-resize-nwse', 'is-resize-nesw');
  };

  const endInteraction = (e?: PointerEvent) => {
    if (
      interactionMode === 'idle' &&
      e &&
      e.type === 'pointerup' &&
      clickCandidate &&
      e.pointerId === clickCandidate.pointerId
    ) {
      const dist = Math.hypot(e.clientX - clickCandidate.clientX, e.clientY - clickCandidate.clientY);
      clickCandidate = null;
      if (dist < 6 && !isInsideDraftBox(e.clientX, e.clientY)) {
        const rect = canvasEl.getBoundingClientRect();
        const wx = Math.floor((e.clientX - rect.left - offsetX) / scale);
        const wy = Math.floor((e.clientY - rect.top - offsetY) / scale);
        if (wx >= 0 && wx < boardWidth && wy >= 0 && wy < boardHeight) {
          const placement = getPlacementAtCoords(wx, wy);
          if (placement) {
            trackPlacementEvent(placement.uuid, 'click');
            if (placement.link_url) {
              openExternalLinkModal(placement);
            }
          }
        }
      }
      return;
    }

    clickCandidate = null;
    if (interactionMode === 'idle') return;
    if (e && activePointerId !== null && e.pointerId !== activePointerId) return;

    if (activePointerId !== null) {
      try {
        if (canvasEl.hasPointerCapture(activePointerId)) {
          canvasEl.releasePointerCapture(activePointerId);
        }
      } catch {}
    }

    interactionMode = 'idle';
    activePointerId = null;
    resizeCorner = null;
    canvasEl.classList.remove('is-panning');
    if (e) {
      updateCursorForPointer(e.clientX, e.clientY, e.shiftKey);
      updateLogoTooltip(e.clientX, e.clientY, e.shiftKey);
    }
    scheduleDraw();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Shift') {
      canvasEl.classList.add('is-pan-ready');
      canvasEl.classList.remove('is-move-ready', 'is-resize-nwse', 'is-resize-nesw');
      hideLogoTooltip();
    }
  };

  const onKeyUp = (e: KeyboardEvent) => {
    if (e.key === 'Shift') {
      canvasEl.classList.remove('is-pan-ready');
    }
  };

  const onWindowBlur = () => {
    clickCandidate = null;
    canvasEl.classList.remove('is-pan-ready', 'is-move-ready', 'is-resize-nwse', 'is-resize-nesw');
    hideLogoTooltip();
    endInteraction();
  };

  const handleFileSelected = (file: File) => {
    if (canvasData.is_closed) {
      showToast(i18n.t('canvas.closed_error'), 'info');
      return;
    }
    const fileNameLower = (file.name || '').toLowerCase();
    const isValidType =
      file.type === 'image/png' ||
      file.type === 'image/svg+xml' ||
      fileNameLower.endsWith('.png') ||
      fileNameLower.endsWith('.svg');

    if (!isValidType) {
      showToast(i18n.t('canvas.file_invalid_format'), 'error');
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      showToast(i18n.t('canvas.file_too_large'), 'error');
      return;
    }

    const objectUrl = URL.createObjectURL(file);
    const img = new Image();

    img.onload = () => {
      URL.revokeObjectURL(objectUrl);

      const natW = Math.max(1, img.naturalWidth || 32);
      const natH = Math.max(1, img.naturalHeight || 32);

      const maxInitW = Math.max(1, Math.min(boardWidth, 160, Math.round(boardWidth * 0.35)));
      const maxInitH = Math.max(1, Math.min(boardHeight, 160, Math.round(boardHeight * 0.35)));

      let initW = natW;
      let initH = natH;
      if (initW > maxInitW || initH > maxInitH) {
        const ratio = Math.min(maxInitW / initW, maxInitH / initH);
        initW = Math.max(1, Math.round(initW * ratio));
        initH = Math.max(1, Math.round(initH * ratio));
      }

      initW = Math.max(1, Math.min(boardWidth, initW));
      initH = Math.max(1, Math.min(boardHeight, initH));

      const viewCenterWorldX = initialized ? Math.round((viewportWidth / 2 - offsetX) / scale) : Math.floor(boardWidth / 2);
      const viewCenterWorldY = initialized ? Math.round((viewportHeight / 2 - offsetY) / scale) : Math.floor(boardHeight / 2);

      const initX = Math.max(0, Math.min(boardWidth - initW, Math.round(viewCenterWorldX - initW / 2)));
      const initY = Math.max(0, Math.min(boardHeight - initH, Math.round(viewCenterWorldY - initH / 2)));

      draft = {
        file,
        fileName: file.name || 'logo',
        height: initH,
        img,
        isInvalidLink: false,
        isOutOfBounds: false,
        linkUrl: '',
        overlapCount: 0,
        overlapKeys: new Set<string>(),
        pixels: [],
        title: '',
        width: initW,
        x: initX,
        y: initY,
      };

      rasterizeDraft();
      scheduleDraw();
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      showToast(i18n.t('canvas.file_load_error'), 'error');
    };

    img.src = objectUrl;
  };

  const handleMetadataChange = (meta: { linkUrl: string; title: string }) => {
    if (!draft) return;
    draft.title = meta.title;
    draft.linkUrl = meta.linkUrl;
    draft.isInvalidLink = !isValidOptionalWebUrl(meta.linkUrl);
    syncDrawerState();
  };

  const handleClearPlacement = () => {
    draft = null;
    syncDrawerState();
    scheduleDraw();
  };

  const handleBuySpace = () => {
    if (canvasData.is_closed) {
      showToast(i18n.t('canvas.closed_error'), 'info');
      return;
    }
    if (!currentUser) {
      showToast(i18n.t('canvas.login_required'), 'info');
      if (navigate) {
        void navigate('/login');
      } else {
        window.location.href = '/login';
      }
      return;
    }

    if (!draft || draft.pixels.length === 0 || draft.overlapCount > 0 || draft.isOutOfBounds || draft.isInvalidLink || draft.pixels.length > MAX_PLACEMENT_PIXELS) {
      return;
    }

    const activeDraft = draft;
    const worldPixels: CanvasPixel[] = activeDraft.pixels.map((p) => ({
      color: p.color,
      x: activeDraft.x + p.x,
      y: activeDraft.y + p.y,
    }));

    void openCanvasCheckoutModal({
      canvasName: canvasData.name,
      canvasUuid: canvasData.uuid,
      file: activeDraft.file,
      linkUrl: activeDraft.linkUrl,
      onSuccess: (paintedPixels, placedLogo) => {
        if (placedLogo) {
          placementsById.set(placedLogo.id, placedLogo);
        }
        if (offscreenCtx) {
          for (const px of paintedPixels) {
            offscreenCtx.fillStyle = px.color;
            offscreenCtx.fillRect(px.x, px.y, 1, 1);
            const key = `${px.x},${px.y}`;
            occupiedPixels.add(key);
            const resolvedId = placedLogo ? placedLogo.id : px.placement_id;
            if (resolvedId) {
              pixelPlacementMap.set(key, Number(resolvedId));
            }
          }
        }
        draft = null;
        syncDrawerState();
        scheduleDraw();
      },
      pixels: worldPixels,
      pricePerPixelCents,
      rect: {
        height: activeDraft.height,
        width: activeDraft.width,
        x: activeDraft.x,
        y: activeDraft.y,
      },
      title: activeDraft.title,
    });
  };

  layoutNav.setCanvasClosed(Boolean(canvasData.is_closed));
  layoutNav.setCanvasDrawerHandlers({
    onBuySpace: handleBuySpace,
    onClearPlacement: handleClearPlacement,
    onFileSelected: handleFileSelected,
    onMetadataChange: handleMetadataChange,
  });
  const unsubscribeAuth = onAuthChange(() => {
    syncDrawerState();
  });
  syncDrawerState();

  canvasEl.addEventListener('wheel', onWheel, { passive: false });
  canvasEl.addEventListener('pointerdown', onPointerDown);
  canvasEl.addEventListener('pointermove', onPointerMove);
  canvasEl.addEventListener('pointerleave', onPointerLeave);
  canvasEl.addEventListener('pointerup', endInteraction);
  canvasEl.addEventListener('pointercancel', endInteraction);
  canvasEl.addEventListener('lostpointercapture', endInteraction);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onWindowBlur);

  registerViewCleanup(container, () => {
    unsubscribeAuth();
    layoutNav.setCanvasClosed(false);
    layoutNav.setCanvasDrawerHandlers(null);
    layoutNav.updateCanvasDrawerState(null);
    resizeObserver.disconnect();
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    canvasEl.removeEventListener('wheel', onWheel);
    canvasEl.removeEventListener('pointerdown', onPointerDown);
    canvasEl.removeEventListener('pointermove', onPointerMove);
    canvasEl.removeEventListener('pointerleave', onPointerLeave);
    canvasEl.removeEventListener('pointerup', endInteraction);
    canvasEl.removeEventListener('pointercancel', endInteraction);
    canvasEl.removeEventListener('lostpointercapture', endInteraction);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onWindowBlur);
  });

  window.requestAnimationFrame(updateViewportSize);

  return container;
}

export {
  createCanvasView
};
