import type { CanvasListResponse } from '../types/canvas.types.js';
import { escapeHtml } from '../utils/dom.util.js';
import { getApi } from '../services/api.service.js';
import { i18n } from '../i18n/i18n.service.js';

async function createHomeView(navigate?: (path: string) => void): Promise<HTMLElement> {
  const container = document.createElement('div');
  container.className = 'component-container component-container--full';
  container.setAttribute('data-ref', 'home-layout');

  const headerBlock = document.createElement('div');
  headerBlock.className = 'component-block component-block--header';
  headerBlock.setAttribute('data-ref', 'header-block');

  headerBlock.innerHTML = `
    <a class="component-brand" data-ref="header-logo-link" href="/" aria-label="${i18n.t('home.brand_name')}">
      <span class="component-brand__text" data-ref="brand-text">Board<span class="component-brand__accent">Stack</span></span>
    </a>
  `;

  const logoLink = headerBlock.querySelector<HTMLAnchorElement>('[data-ref="header-logo-link"]');
  logoLink?.addEventListener('click', (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (navigate) {
      navigate('/');
    } else {
      window.location.href = '/';
    }
  });

  const contentBlock = document.createElement('div');
  contentBlock.className = 'component-block';
  contentBlock.setAttribute('data-ref', 'home-content-block');

  contentBlock.innerHTML = `
    <h1 class="component-title" data-ref="home-title">${i18n.t('home.title')}</h1>
    <p class="component-subtitle" data-ref="home-description">${i18n.t('home.description')}</p>
  `;

  const canvasesBlock = document.createElement('div');
  canvasesBlock.className = 'component-block component-block--plain';
  canvasesBlock.setAttribute('data-ref', 'home-canvases-block');

  const gridEl = document.createElement('div');
  gridEl.className = 'component-grid component-grid--cards';
  gridEl.setAttribute('data-ref', 'home-canvases-grid');
  gridEl.innerHTML = `<div class="component-empty-state" data-ref="home-canvases-loading">${i18n.t('home.canvases_loading')}</div>`;

  canvasesBlock.appendChild(gridEl);

  container.appendChild(headerBlock);
  container.appendChild(contentBlock);
  container.appendChild(canvasesBlock);

  try {
    const res = await getApi<CanvasListResponse>(`/api/canvases?lang=${encodeURIComponent(i18n.getLanguage())}`);
    if (!res.ok) {
      gridEl.className = 'component-empty-state';
      gridEl.textContent = i18n.t('home.canvases_error');
    } else {
      const canvases = res.canvases || [];
      if (canvases.length === 0) {
        gridEl.className = 'component-empty-state';
        gridEl.textContent = i18n.t('home.canvases_empty');
      } else {
        gridEl.innerHTML = canvases
          .map(
            (canvas) => `
              <a class="component-tile" data-ref="canvas-card" data-canvas-uuid="${escapeHtml(canvas.uuid)}" href="/c/${encodeURIComponent(canvas.uuid)}">
                <div class="component-tile__surface" data-ref="canvas-card-surface">
                  <img
                    class="component-tile__preview"
                    data-ref="canvas-card-preview"
                    src="/api/canvases/${encodeURIComponent(canvas.uuid)}/preview?v=${encodeURIComponent(canvas.updated_at)}"
                    alt="${escapeHtml(canvas.name)}"
                    loading="lazy"
                  />
                </div>
                <div class="component-tile__body" data-ref="canvas-card-body">
                  <div class="component-tile__head" data-ref="canvas-card-head">
                    <span class="component-tile__title" data-ref="canvas-card-title">${escapeHtml(canvas.name)}</span>
                    ${canvas.canvas_type === 'secret' ? `<span class="component-badge component-badge--info component-badge--sm" data-ref="canvas-card-secret-badge">${escapeHtml(i18n.t('canvas.secret_badge'))}</span>` : ''}
                    ${canvas.canvas_type === 'place' ? `<span class="component-badge component-badge--success component-badge--sm" data-ref="canvas-card-place-badge">${escapeHtml(i18n.t('canvas.place_badge'))}</span>` : ''}
                    ${canvas.is_closed ? `<span class="component-badge component-badge--neutral component-badge--sm" data-ref="canvas-card-closed-badge">${escapeHtml(i18n.t('canvas.closed_badge'))}</span>` : ''}
                  </div>
                  ${canvas.description && canvas.description.trim() ? `<p class="component-tile__desc" data-ref="canvas-card-desc">${escapeHtml(canvas.description.trim())}</p>` : ''}
                </div>
              </a>
            `
          )
          .join('');
      }
    }
  } catch {
    gridEl.className = 'component-empty-state';
    gridEl.textContent = i18n.t('home.canvases_error');
  }

  return container;
}

export {
  createHomeView
};
