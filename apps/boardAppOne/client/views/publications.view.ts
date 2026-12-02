import { deleteApi, getApi, patchApi } from '../services/api.service.js';
import type {
  DeleteUserCanvasDesignsResponse,
  UpdateUserCanvasDesignResponse,
  UserCanvasDesignItem,
  UserCanvasDesignsResponse,
} from '../types/canvas.types.js';
import { escapeHtml, setupDropdown, type DropdownController } from '../utils/dom.util.js';
import { getCountryDisplayName, getCountryOptions, normalizeCountryCode } from '../utils/countries.util.js';
import { i18n } from '../i18n/i18n.service.js';
import { openModal } from '../components/modal.component.js';
import { renderIcons } from '../services/icon.service.js';
import { showToast } from '../services/toast.service.js';

type PublicationTab = 'all' | 'logo' | 'secret';

function formatShortUrl(urlStr: string): string {
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.replace(/^www\./i, '');
    const suffix = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '';
    const combined = `${host}${suffix}`;
    return combined.length > 36 ? `${combined.slice(0, 33)}...` : combined;
  } catch {
    return urlStr.length > 36 ? `${urlStr.slice(0, 33)}...` : urlStr;
  }
}

function formatShortMessagePreview(raw: string): string {
  const compact = raw.replace(/\s+/g, ' ').trim();
  return compact.length > 100 ? `${compact.slice(0, 99).trimEnd()}…` : compact;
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

async function createPublicationsView(navigate?: (path: string) => void): Promise<HTMLElement> {
  const container = document.createElement('div');
  container.className = 'component-container component-container--flush-fill';
  container.setAttribute('data-ref', 'publications-layout');

  container.innerHTML = `
    <div class="component-block component-block--flush" data-ref="publications-card">
      <div class="component-block__header" data-ref="publications-header">
        <div class="component-title-badge" data-ref="publications-title-badge">
          <h1 class="component-title-badge__text" data-ref="publications-title">${escapeHtml(i18n.t('publications.title'))}</h1>
          <span class="component-badge component-badge--neutral component-badge--sm is-hidden" data-ref="publications-total-count"></span>
          <span class="component-badge component-badge--neutral component-badge--sm is-hidden" data-ref="publications-selection-count"></span>
        </div>
        <div class="component-block__actions" data-ref="publications-header-actions">
          <div class="component-group component-group--actions is-hidden" data-ref="publications-selection-toolbar">
            <button type="button" class="component-button component-button--h34 component-button--icon-only is-hidden" data-ref="btn-publications-open" data-tooltip="${escapeHtml(i18n.t('publications.open_canvas_btn'))}" aria-label="${escapeHtml(i18n.t('publications.open_canvas_btn'))}">
              <svg class="component-icon" aria-hidden="true"><use href="/icons.svg#open_in_new"></use></svg>
            </button>
            <button type="button" class="component-button component-button--h34 component-button--icon-only" data-ref="btn-publications-export-pdf" data-tooltip="${escapeHtml(i18n.t('publications.export_pdf_btn'))}" aria-label="${escapeHtml(i18n.t('publications.export_pdf_btn'))}">
              <svg class="component-icon" aria-hidden="true"><use href="/icons.svg#picture_as_pdf"></use></svg>
            </button>
            <button type="button" class="component-button component-button--h34 component-button--icon-only is-hidden" data-ref="btn-publications-edit" data-tooltip="${escapeHtml(i18n.t('publications.edit_btn'))}" aria-label="${escapeHtml(i18n.t('publications.edit_btn'))}">
              <svg class="component-icon" aria-hidden="true"><use href="/icons.svg#edit"></use></svg>
            </button>
            <button type="button" class="component-button component-button--h34 component-button--danger" data-ref="btn-publications-delete">
              <svg class="component-icon" aria-hidden="true"><use href="/icons.svg#delete"></use></svg>
              <span data-ref="btn-publications-delete-label">${escapeHtml(i18n.t('publications.delete_btn'))}</span>
            </button>
          </div>
        </div>
      </div>

      <div class="component-block__scrollable" data-ref="publications-scrollable">
        <div class="component-promo-bar component-promo-bar--flush is-hidden" data-ref="publications-pro-banner">
          <span class="component-promo-bar__text">
            <svg class="component-icon" aria-hidden="true"><use href="/icons.svg#show_chart"></use></svg>
            <span>${escapeHtml(i18n.t('publications.pro_banner_text'))}</span>
          </span>
          <button type="button" class="component-button component-button--h34 component-button--black" data-ref="btn-publications-get-pro">
            ${escapeHtml(i18n.t('publications.pro_banner_cta'))}
          </button>
        </div>

        <div class="component-filter-bar is-hidden" data-ref="publications-filter-bar">
          <div class="component-toggle-pill component-toggle-pill--slider component-toggle-pill--sm" data-ref="publications-tabs" data-tabs="3" data-active-index="0">
            <div class="component-toggle-indicator" aria-hidden="true"></div>
            <button type="button" class="component-tab is-active" data-ref="tab-publications-all" data-tab="all"></button>
            <button type="button" class="component-tab" data-ref="tab-publications-logo" data-tab="logo"></button>
            <button type="button" class="component-tab" data-ref="tab-publications-secret" data-tab="secret"></button>
          </div>

          <div class="component-search component-search--compact" data-ref="publications-search-box">
            <span class="component-search__icon" aria-hidden="true">
              <svg class="component-icon"><use href="/icons.svg#search"></use></svg>
            </span>
            <div class="component-search__input-box">
              <input
                type="search"
                class="component-search__input"
                data-ref="input-publications-search"
                placeholder="${escapeHtml(i18n.t('publications.search_placeholder'))}"
                aria-label="${escapeHtml(i18n.t('publications.search_placeholder'))}"
              />
            </div>
          </div>
        </div>

        <div class="component-summary-strip is-hidden" data-ref="publications-summary-strip"></div>

        <div class="component-table-wrapper component-table-wrapper--flush" data-ref="publications-content">
          <div class="component-empty-state" data-ref="publications-loading">${escapeHtml(i18n.t('publications.loading'))}</div>
        </div>
      </div>
    </div>
  `;

  renderIcons(container);

  const toolbarEl = container.querySelector<HTMLElement>('[data-ref="publications-selection-toolbar"]');
  const totalCountEl = container.querySelector<HTMLElement>('[data-ref="publications-total-count"]');
  const selectionCountEl = container.querySelector<HTMLElement>('[data-ref="publications-selection-count"]');
  const openCanvasBtn = container.querySelector<HTMLButtonElement>('[data-ref="btn-publications-open"]');
  const exportPdfBtn = container.querySelector<HTMLButtonElement>('[data-ref="btn-publications-export-pdf"]');
  const editBtn = container.querySelector<HTMLButtonElement>('[data-ref="btn-publications-edit"]');
  const deleteBtn = container.querySelector<HTMLButtonElement>('[data-ref="btn-publications-delete"]');
  const deleteBtnLabel = container.querySelector<HTMLElement>('[data-ref="btn-publications-delete-label"]');

  const proBannerEl = container.querySelector<HTMLElement>('[data-ref="publications-pro-banner"]');
  const proBannerBtn = container.querySelector<HTMLButtonElement>('[data-ref="btn-publications-get-pro"]');
  const filterBarEl = container.querySelector<HTMLElement>('[data-ref="publications-filter-bar"]');
  const tabsPillEl = container.querySelector<HTMLElement>('[data-ref="publications-tabs"]');
  const tabButtons = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-ref^="tab-publications-"]'));
  const searchInputEl = container.querySelector<HTMLInputElement>('[data-ref="input-publications-search"]');
  const summaryStripEl = container.querySelector<HTMLElement>('[data-ref="publications-summary-strip"]');
  const contentEl = container.querySelector<HTMLElement>('[data-ref="publications-content"]');

  const goToPath = (path: string) => {
    if (navigate) {
      navigate(path);
    } else {
      window.location.href = path;
    }
  };

  proBannerBtn?.addEventListener('click', () => {
    goToPath('/pricing');
  });

  let items: UserCanvasDesignItem[] = [];
  let isPro = false;
  let activeTab: PublicationTab = 'all';
  let searchQuery = '';
  const selectedUuids = new Set<string>();

  const getTabItems = (tab: PublicationTab = activeTab): UserCanvasDesignItem[] => {
    if (tab === 'logo') {
      return items.filter((item) => item.canvas_type !== 'secret');
    }
    if (tab === 'secret') {
      return items.filter((item) => item.canvas_type === 'secret');
    }
    return items;
  };

  const getFilteredItems = (): UserCanvasDesignItem[] => {
    const scoped = getTabItems(activeTab);
    const term = searchQuery.trim().toLowerCase();
    if (!term) {
      return scoped;
    }
    return scoped.filter((item) => {
      const haystacks = [
        item.canvas_name,
        item.title || '',
        item.author_name || '',
        item.link_url || '',
      ];
      return haystacks.some((val) => val.toLowerCase().includes(term));
    });
  };

  const pruneSelection = (visibleItems: UserCanvasDesignItem[]) => {
    const visibleSet = new Set(visibleItems.map((item) => item.uuid));
    for (const uuid of Array.from(selectedUuids)) {
      if (!visibleSet.has(uuid)) {
        selectedUuids.delete(uuid);
      }
    }
  };

  const syncSelectionToolbar = () => {
    const count = selectedUuids.size;
    if (!toolbarEl) return;

    if (count === 0) {
      toolbarEl.classList.add('is-hidden');
      openCanvasBtn?.classList.add('is-hidden');
      editBtn?.classList.add('is-hidden');
      selectionCountEl?.classList.add('is-hidden');
      if (selectionCountEl) {
        selectionCountEl.textContent = '';
      }
      return;
    }

    toolbarEl.classList.remove('is-hidden');
    openCanvasBtn?.classList.toggle('is-hidden', count !== 1);
    editBtn?.classList.toggle('is-hidden', count !== 1);

    if (selectionCountEl) {
      selectionCountEl.classList.remove('is-hidden');
      selectionCountEl.textContent = count === 1
        ? i18n.t('publications.selected_count_single')
        : i18n.t('publications.selected_count_plural', { count });
    }
    if (deleteBtnLabel) {
      deleteBtnLabel.textContent = count === 1
        ? i18n.t('publications.delete_btn')
        : i18n.t('publications.delete_btn_plural', { count });
    }
  };

  const renderStatCell = (val: number | null) => {
    if (isPro) {
      return String(val ?? 0);
    }
    return `<span class="component-badge component-badge--pill" data-ref="stat-pro-badge">${escapeHtml(i18n.t('publications.pro_locked_badge'))}</span>`;
  };

  const renderReactionsCell = (item: UserCanvasDesignItem) => {
    const likes = item.likes_count || 0;
    const dislikes = item.dislikes_count || 0;
    return `
      <div class="component-table__reactions" data-ref="publication-reactions">
        <span class="component-table__reaction-item" data-ref="publication-likes">
          <svg class="component-icon" aria-hidden="true"><use href="/icons.svg#thumb_up"></use></svg>
          <span>${likes.toLocaleString()}</span>
        </span>
        <span class="component-table__reaction-item" data-ref="publication-dislikes">
          <svg class="component-icon" aria-hidden="true"><use href="/icons.svg#thumb_down"></use></svg>
          <span>${dislikes.toLocaleString()}</span>
        </span>
      </div>
    `;
  };

  const syncHeaderAndFilterControls = () => {
    const allCount = items.length;
    const logoCount = items.filter((item) => item.canvas_type !== 'secret').length;
    const secretCount = items.filter((item) => item.canvas_type === 'secret').length;

    if (totalCountEl) {
      totalCountEl.textContent = String(allCount);
      totalCountEl.classList.toggle('is-hidden', allCount === 0);
    }

    if (proBannerEl) {
      proBannerEl.classList.toggle('is-hidden', isPro || allCount === 0);
    }

    if (filterBarEl) {
      filterBarEl.classList.toggle('is-hidden', allCount === 0);
    }

    const tabIndexMap: Record<PublicationTab, number> = {
      all: 0,
      logo: 1,
      secret: 2,
    };
    tabsPillEl?.setAttribute('data-active-index', String(tabIndexMap[activeTab]));

    tabButtons.forEach((btn) => {
      const tab = (btn.getAttribute('data-tab') || 'all') as PublicationTab;
      btn.classList.toggle('is-active', tab === activeTab);
      if (tab === 'all') {
        btn.textContent = i18n.t('publications.tab_all', { count: allCount });
      } else if (tab === 'logo') {
        btn.textContent = i18n.t('publications.tab_logos', { count: logoCount });
      } else {
        btn.textContent = i18n.t('publications.tab_secrets', { count: secretCount });
      }
    });
  };

  const renderSummaryStrip = (scopedItems: UserCanvasDesignItem[], filteredItems: UserCanvasDesignItem[]) => {
    if (!summaryStripEl) return;

    if (items.length === 0) {
      summaryStripEl.classList.add('is-hidden');
      summaryStripEl.innerHTML = '';
      return;
    }

    summaryStripEl.classList.remove('is-hidden');

    const totalLogos = scopedItems.filter((item) => item.canvas_type !== 'secret').length;
    const totalSecrets = scopedItems.filter((item) => item.canvas_type === 'secret').length;
    const totalHovers = scopedItems.reduce((acc, item) => acc + (item.hover_count || 0), 0);
    const totalClicks = scopedItems.reduce((acc, item) => acc + (item.click_count || 0), 0);
    const totalRedirects = scopedItems.reduce((acc, item) => acc + (item.redirect_count || 0), 0);
    const totalLikes = scopedItems.reduce((acc, item) => acc + (item.likes_count || 0), 0);

    const cardOneMeta = searchQuery.trim()
      ? i18n.t('publications.summary_filtered', { count: filteredItems.length })
      : activeTab === 'all'
        ? i18n.t('publications.summary_breakdown', { logos: totalLogos, secrets: totalSecrets })
        : '';

    const fourthLabel = activeTab === 'logo'
      ? i18n.t('publications.summary_visits')
      : i18n.t('publications.summary_likes');
    const fourthValue = activeTab === 'logo'
      ? (isPro ? totalRedirects.toLocaleString() : `<span class="component-badge component-badge--pill">${escapeHtml(i18n.t('publications.pro_locked_badge'))}</span>`)
      : totalLikes.toLocaleString();

    summaryStripEl.innerHTML = `
      <div class="component-summary-strip__item" data-ref="summary-total">
        <span class="component-summary-strip__label">${escapeHtml(i18n.t('publications.summary_total'))}</span>
        <span class="component-summary-strip__value">${scopedItems.length.toLocaleString()}</span>
        ${cardOneMeta ? `<span class="component-summary-strip__meta">${escapeHtml(cardOneMeta)}</span>` : ''}
      </div>
      <div class="component-summary-strip__item" data-ref="summary-impressions">
        <span class="component-summary-strip__label">${escapeHtml(i18n.t('publications.summary_impressions'))}</span>
        <span class="component-summary-strip__value">${isPro ? totalHovers.toLocaleString() : `<span class="component-badge component-badge--pill">${escapeHtml(i18n.t('publications.pro_locked_badge'))}</span>`}</span>
      </div>
      <div class="component-summary-strip__item" data-ref="summary-clicks">
        <span class="component-summary-strip__label">${escapeHtml(i18n.t('publications.summary_clicks'))}</span>
        <span class="component-summary-strip__value">${isPro ? totalClicks.toLocaleString() : `<span class="component-badge component-badge--pill">${escapeHtml(i18n.t('publications.pro_locked_badge'))}</span>`}</span>
      </div>
      <div class="component-summary-strip__item" data-ref="summary-engagement">
        <span class="component-summary-strip__label">${escapeHtml(fourthLabel)}</span>
        <span class="component-summary-strip__value">${fourthValue}</span>
      </div>
    `;
  };

  const renderTable = () => {
    if (!contentEl) return;

    syncHeaderAndFilterControls();
    const scopedItems = getTabItems(activeTab);
    const filteredItems = getFilteredItems();
    pruneSelection(filteredItems);
    renderSummaryStrip(scopedItems, filteredItems);

    if (items.length === 0) {
      contentEl.innerHTML = `
        <div class="component-empty-state" data-ref="publications-empty-state">
          <strong>${escapeHtml(i18n.t('publications.empty_title'))}</strong>
          <span>${escapeHtml(i18n.t('publications.empty_desc'))}</span>
          <button type="button" class="component-button component-button--h34 component-button--black" data-ref="btn-publications-explore">
            ${escapeHtml(i18n.t('publications.empty_cta'))}
          </button>
        </div>
      `;
      const exploreBtn = contentEl.querySelector<HTMLButtonElement>('[data-ref="btn-publications-explore"]');
      exploreBtn?.addEventListener('click', () => goToPath('/'));
      syncSelectionToolbar();
      return;
    }

    if (filteredItems.length === 0) {
      let emptyDesc = i18n.t('publications.empty_filtered_desc');
      if (!searchQuery.trim() && activeTab === 'logo') {
        emptyDesc = i18n.t('publications.empty_filtered_logos');
      } else if (!searchQuery.trim() && activeTab === 'secret') {
        emptyDesc = i18n.t('publications.empty_filtered_secrets');
      }

      contentEl.innerHTML = `
        <div class="component-empty-state" data-ref="publications-filtered-empty">
          <strong>${escapeHtml(i18n.t('publications.empty_filtered_title'))}</strong>
          <span>${escapeHtml(emptyDesc)}</span>
          <button type="button" class="component-button component-button--h34" data-ref="btn-publications-clear-filters">
            ${escapeHtml(i18n.t('publications.clear_filters'))}
          </button>
        </div>
      `;
      const clearFiltersBtn = contentEl.querySelector<HTMLButtonElement>('[data-ref="btn-publications-clear-filters"]');
      clearFiltersBtn?.addEventListener('click', () => {
        activeTab = 'all';
        searchQuery = '';
        if (searchInputEl) {
          searchInputEl.value = '';
        }
        renderTable();
      });
      syncSelectionToolbar();
      return;
    }

    const renderPrimaryInfoCell = (d: UserCanvasDesignItem, showTypeBadge: boolean) => {
      const isSecret = d.canvas_type === 'secret';
      const canvasDeepLink = `/c/${encodeURIComponent(d.canvas_uuid)}?design=${encodeURIComponent(d.uuid)}`;
      const typeBadgeHtml = showTypeBadge
        ? `<span class="component-badge component-badge--sm ${isSecret ? 'component-badge--info' : 'component-badge--neutral'}" data-ref="publication-type-badge">${escapeHtml(i18n.t(isSecret ? 'publications.type_secret' : 'publications.type_logo'))}</span>`
        : '';
      const metaText = isSecret
        ? i18n.t('publications.secret_coords_meta', { x: d.x, y: d.y })
        : i18n.t('publications.logo_pixels_meta', { height: d.height, pixels: d.pixel_count, width: d.width });

      return `
        <td class="component-table__cell--pl20">
          <div class="component-table__design">
            <div class="component-thumb" data-ref="publication-row-thumb">
              <img
                class="component-thumb__img${isSecret ? ' component-thumb__img--cover' : ''}"
                src="/api/canvases/my-publications/${encodeURIComponent(d.uuid)}/preview"
                alt="${escapeHtml(d.title || d.canvas_name)}"
                loading="lazy"
              />
            </div>
            <div class="component-table__design-info">
              <div class="component-table__head-row">
                <a class="component-table__design-canvas" href="${canvasDeepLink}" data-ref="publication-row-canvas-link">${escapeHtml(d.canvas_name)}</a>
                ${typeBadgeHtml}
              </div>
              <span class="component-table__design-meta">${escapeHtml(metaText)}</span>
            </div>
          </div>
        </td>
      `;
    };

    let headHtml = '';
    let rowsHtml = '';

    if (activeTab === 'logo') {
      headHtml = `
        <tr>
          <th class="component-table__cell--pl20">${escapeHtml(i18n.t('publications.col_design'))}</th>
          <th>${escapeHtml(i18n.t('publications.col_title'))}</th>
          <th>${escapeHtml(i18n.t('publications.col_url'))}</th>
          <th class="component-table__cell--num">${escapeHtml(i18n.t('publications.col_hovers'))}</th>
          <th class="component-table__cell--num">${escapeHtml(i18n.t('publications.col_clicks'))}</th>
          <th class="component-table__cell--num component-table__cell--pr20">${escapeHtml(i18n.t('publications.col_redirects'))}</th>
        </tr>
      `;

      rowsHtml = filteredItems
        .map((d) => {
          const isSelected = selectedUuids.has(d.uuid);
          const titleText = d.title ? escapeHtml(formatShortMessagePreview(d.title)) : escapeHtml(i18n.t('publications.no_title'));
          const hiddenBadgeHtml = d.is_hidden
            ? ` <span class="component-badge component-badge--warning component-badge--pill" data-ref="publication-hidden-badge">${escapeHtml(i18n.t('publications.status_hidden'))}</span>`
            : '';
          const urlHtml = d.link_url
            ? `<a class="component-table__link" href="${escapeHtml(d.link_url)}" target="_blank" rel="noopener noreferrer" data-ref="publication-row-link">${escapeHtml(formatShortUrl(d.link_url))}</a>`
            : escapeHtml(i18n.t('publications.no_url'));

          return `
            <tr data-ref="publication-row" data-placement-uuid="${escapeHtml(d.uuid)}" data-selectable="true" class="${isSelected ? 'is-selected' : ''}">
              ${renderPrimaryInfoCell(d, false)}
              <td>${titleText}${hiddenBadgeHtml}</td>
              <td class="component-table__cell--url">${urlHtml}</td>
              <td class="component-table__cell--num" data-ref="publication-stat-hovers">${renderStatCell(d.hover_count)}</td>
              <td class="component-table__cell--num" data-ref="publication-stat-clicks">${renderStatCell(d.click_count)}</td>
              <td class="component-table__cell--num component-table__cell--pr20" data-ref="publication-stat-redirects">${renderStatCell(d.redirect_count)}</td>
            </tr>
          `;
        })
        .join('');
    } else if (activeTab === 'secret') {
      headHtml = `
        <tr>
          <th class="component-table__cell--pl20">${escapeHtml(i18n.t('publications.col_pixel'))}</th>
          <th>${escapeHtml(i18n.t('publications.col_message'))}</th>
          <th>${escapeHtml(i18n.t('publications.col_author'))}</th>
          <th class="component-table__cell--num">${escapeHtml(i18n.t('publications.col_reactions'))}</th>
          <th class="component-table__cell--num">${escapeHtml(i18n.t('publications.col_hovers'))}</th>
          <th class="component-table__cell--num component-table__cell--pr20">${escapeHtml(i18n.t('publications.col_clicks'))}</th>
        </tr>
      `;

      rowsHtml = filteredItems
        .map((d) => {
          const isSelected = selectedUuids.has(d.uuid);
          const messageText = d.title ? escapeHtml(formatShortMessagePreview(d.title)) : escapeHtml(i18n.t('publications.no_title'));
          const hiddenBadgeHtml = d.is_hidden
            ? ` <span class="component-badge component-badge--warning component-badge--pill" data-ref="publication-hidden-badge">${escapeHtml(i18n.t('publications.status_hidden'))}</span>`
            : '';
          const authorLabel = d.is_anonymous || !d.author_name
            ? i18n.t('publications.author_anonymous')
            : d.author_name;
          const countryLabel = getCountryDisplayName(d.country_code, i18n.getLanguage());

          return `
            <tr data-ref="publication-row" data-placement-uuid="${escapeHtml(d.uuid)}" data-selectable="true" class="${isSelected ? 'is-selected' : ''}">
              ${renderPrimaryInfoCell(d, false)}
              <td><span class="component-table__primary-text">${messageText}</span>${hiddenBadgeHtml}</td>
              <td><span class="component-table__caption">${escapeHtml(`${authorLabel} · ${countryLabel}`)}</span></td>
              <td class="component-table__cell--num">${renderReactionsCell(d)}</td>
              <td class="component-table__cell--num" data-ref="publication-stat-hovers">${renderStatCell(d.hover_count)}</td>
              <td class="component-table__cell--num component-table__cell--pr20" data-ref="publication-stat-clicks">${renderStatCell(d.click_count)}</td>
            </tr>
          `;
        })
        .join('');
    } else {
      headHtml = `
        <tr>
          <th class="component-table__cell--pl20">${escapeHtml(i18n.t('publications.col_publication'))}</th>
          <th>${escapeHtml(i18n.t('publications.col_content'))}</th>
          <th class="component-table__cell--num">${escapeHtml(i18n.t('publications.col_reactions'))}</th>
          <th class="component-table__cell--num">${escapeHtml(i18n.t('publications.col_hovers'))}</th>
          <th class="component-table__cell--num">${escapeHtml(i18n.t('publications.col_clicks'))}</th>
          <th class="component-table__cell--num component-table__cell--pr20">${escapeHtml(i18n.t('publications.col_redirects'))}</th>
        </tr>
      `;

      rowsHtml = filteredItems
        .map((d) => {
          const isSelected = selectedUuids.has(d.uuid);
          const isSecret = d.canvas_type === 'secret';
          const primaryText = d.title ? escapeHtml(formatShortMessagePreview(d.title)) : escapeHtml(i18n.t('publications.no_title'));
          const hiddenBadgeHtml = d.is_hidden
            ? `<span class="component-badge component-badge--warning component-badge--pill" data-ref="publication-hidden-badge">${escapeHtml(i18n.t('publications.status_hidden'))}</span>`
            : '';

          let captionHtml = '';
          if (isSecret) {
            const authorLabel = d.is_anonymous || !d.author_name
              ? i18n.t('publications.author_anonymous')
              : i18n.t('publications.author_by', { name: d.author_name });
            const countryLabel = getCountryDisplayName(d.country_code, i18n.getLanguage());
            captionHtml = `<span>${escapeHtml(`${authorLabel} · ${countryLabel}`)}</span>`;
          } else if (d.link_url) {
            captionHtml = `<a class="component-table__link" href="${escapeHtml(d.link_url)}" target="_blank" rel="noopener noreferrer" data-ref="publication-row-link">${escapeHtml(formatShortUrl(d.link_url))}</a>`;
          }

          const visitsCell = isSecret ? escapeHtml(i18n.t('publications.no_url')) : renderStatCell(d.redirect_count);

          return `
            <tr data-ref="publication-row" data-placement-uuid="${escapeHtml(d.uuid)}" data-selectable="true" class="${isSelected ? 'is-selected' : ''}">
              ${renderPrimaryInfoCell(d, true)}
              <td>
                <div class="component-table__content-cell">
                  <span class="component-table__primary-text">${primaryText}</span>
                  ${(captionHtml || hiddenBadgeHtml) ? `<div class="component-table__caption">${captionHtml}${hiddenBadgeHtml}</div>` : ''}
                </div>
              </td>
              <td class="component-table__cell--num">${renderReactionsCell(d)}</td>
              <td class="component-table__cell--num" data-ref="publication-stat-hovers">${renderStatCell(d.hover_count)}</td>
              <td class="component-table__cell--num" data-ref="publication-stat-clicks">${renderStatCell(d.click_count)}</td>
              <td class="component-table__cell--num component-table__cell--pr20" data-ref="publication-stat-redirects">${visitsCell}</td>
            </tr>
          `;
        })
        .join('');
    }

    contentEl.innerHTML = `
      <table class="component-table component-table--flush" data-ref="publications-table">
        <thead>
          ${headHtml}
        </thead>
        <tbody>
          ${rowsHtml}
        </tbody>
      </table>
    `;

    renderIcons(contentEl);

    contentEl.querySelectorAll<HTMLTableRowElement>('[data-ref="publication-row"]').forEach((rowEl) => {
      rowEl.addEventListener('click', (e: MouseEvent) => {
        const target = e.target as HTMLElement | null;
        if (target?.closest('a, button')) {
          return;
        }
        const placementUuid = rowEl.getAttribute('data-placement-uuid');
        if (!placementUuid) return;
        if (selectedUuids.has(placementUuid)) {
          selectedUuids.delete(placementUuid);
        } else {
          selectedUuids.add(placementUuid);
        }
        renderTable();
      });
    });

    syncSelectionToolbar();
  };

  tabButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextTab = (btn.getAttribute('data-tab') || 'all') as PublicationTab;
      if (nextTab === activeTab) return;
      activeTab = nextTab;
      renderTable();
    });
  });

  searchInputEl?.addEventListener('input', () => {
    searchQuery = searchInputEl.value || '';
    renderTable();
  });

  openCanvasBtn?.addEventListener('click', () => {
    if (selectedUuids.size !== 1) return;
    const [targetUuid] = Array.from(selectedUuids);
    const targetItem = items.find((item) => item.uuid === targetUuid);
    if (!targetItem) return;
    goToPath(`/c/${encodeURIComponent(targetItem.canvas_uuid)}?design=${encodeURIComponent(targetItem.uuid)}`);
  });

  const handleDocumentKeyDown = (e: KeyboardEvent) => {
    if (!container.isConnected) {
      document.removeEventListener('keydown', handleDocumentKeyDown);
      return;
    }
    if (e.key === 'Escape' && selectedUuids.size > 0) {
      selectedUuids.clear();
      renderTable();
    }
  };
  document.addEventListener('keydown', handleDocumentKeyDown);

  let isExportingPdf = false;
  exportPdfBtn?.addEventListener('click', async () => {
    if (selectedUuids.size === 0 || isExportingPdf) return;

    if (!isPro) {
      showToast(i18n.t('publications.export_pdf_pro_required'), 'info');
      goToPath('/pricing');
      return;
    }

    isExportingPdf = true;
    exportPdfBtn.disabled = true;

    try {
      const response = await fetch('/api/canvases/my-publications/report-pdf', {
        body: JSON.stringify({
          labels: {
            colClicks: i18n.t('publications.pdf_col_clicks'),
            colCtr: i18n.t('publications.pdf_col_ctr'),
            colDesign: i18n.t('publications.pdf_col_design'),
            colImpressions: i18n.t('publications.pdf_col_impressions'),
            colUrl: i18n.t('publications.pdf_col_url'),
            colVisits: i18n.t('publications.pdf_col_visits'),
            footerPage: i18n.t('publications.pdf_footer_page'),
            generatedAt: i18n.t('publications.pdf_generated_at'),
            summaryClicks: i18n.t('publications.pdf_summary_clicks'),
            summaryDesigns: i18n.t('publications.pdf_summary_designs'),
            summaryImpressions: i18n.t('publications.pdf_summary_impressions'),
            summaryVisits: i18n.t('publications.pdf_summary_visits'),
            title: i18n.t('publications.pdf_title'),
          },
          placementUuids: Array.from(selectedUuids),
        }),
        headers: {
          'Content-Type': 'application/json',
        },
        method: 'POST',
      });

      if (!response.ok) {
        let errorMessage = i18n.t('publications.export_pdf_error');
        try {
          const errJson = await response.json();
          if (errJson?.error) {
            errorMessage = errJson.error;
          }
        } catch {}
        showToast(errorMessage, 'error');
        return;
      }

      const blob = await response.blob();
      const blobUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = blobUrl;
      anchor.download = 'boardstack-estadisticas-publicaciones.pdf';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      showToast(i18n.t('publications.export_pdf_success'), 'success');
    } catch {
      showToast(i18n.t('publications.export_pdf_error'), 'error');
    } finally {
      isExportingPdf = false;
      exportPdfBtn.disabled = false;
    }
  });

  editBtn?.addEventListener('click', () => {
    if (selectedUuids.size !== 1) return;
    const [targetUuid] = Array.from(selectedUuids);
    const selectedItem = items.find((item) => item.uuid === targetUuid);
    if (!selectedItem) return;

    if (!isPro) {
      showToast(i18n.t('publications.edit_pro_required'), 'info');
      goToPath('/pricing');
      return;
    }

    const isSecretPlacement = selectedItem.canvas_type === 'secret';
    const currentMessage = selectedItem.title || '';
    const initialCountryCode = normalizeCountryCode(selectedItem.country_code);
    let editCountryCode = initialCountryCode;
    let editCountryDropdown: DropdownController | null = null;

    const bodyHtml = isSecretPlacement
      ? `
      <div class="component-form" data-ref="edit-publication-form">
        <label class="component-form__field">
          <span class="component-drawer__field-head">
            <span class="component-form__label">${escapeHtml(i18n.t('canvas.secret_message_label'))}</span>
            <span class="component-drawer__char-count" data-ref="edit-secret-char-count">${escapeHtml(`${currentMessage.length.toLocaleString()} / ${(2500).toLocaleString()}`)}</span>
          </span>
          <textarea
            class="component-drawer__textarea"
            data-ref="input-edit-publication-title"
            maxlength="2500"
            placeholder="${escapeHtml(i18n.t('canvas.secret_message_placeholder'))}"
          >${escapeHtml(currentMessage)}</textarea>
        </label>
        <label class="component-drawer__checkbox-row">
          <input
            type="checkbox"
            class="component-checkbox"
            data-ref="input-edit-publication-anonymous"
            ${selectedItem.is_anonymous ? 'checked' : ''}
          />
          <span>${escapeHtml(i18n.t('canvas.secret_publish_anonymous'))}</span>
        </label>
        <label class="component-form__field${selectedItem.is_anonymous ? ' is-hidden' : ''}" data-ref="edit-publication-author-field">
          <span class="component-form__label">${escapeHtml(i18n.t('canvas.secret_author_label'))}</span>
          <input
            type="text"
            class="component-form__input"
            data-ref="input-edit-publication-author"
            maxlength="60"
            value="${escapeHtml(selectedItem.author_name || '')}"
            placeholder="${escapeHtml(i18n.t('canvas.secret_author_placeholder'))}"
          />
        </label>
        <div class="component-form__field" data-ref="edit-publication-country-field">
          <span class="component-form__label">${escapeHtml(i18n.t('canvas.secret_country_label'))}</span>
          <div class="component-dropdown component-dropdown--full dropdown-wrapper" data-ref="dropdown-wrapper-edit-pub-country">
            <button type="button" class="component-dropdown__trigger dropdown-trigger" data-ref="btn-trigger-edit-pub-country" aria-label="${escapeHtml(i18n.t('canvas.secret_country_label'))}">
              <div class="component-dropdown__trigger-left dropdown-trigger__left">
                <svg class="component-icon component-dropdown__trigger-icon dropdown-trigger__icon" aria-hidden="true"><use href="/icons.svg#language"></use></svg>
                <span class="component-dropdown__trigger-text dropdown-trigger__text" data-ref="edit-pub-country-selected-text">${escapeHtml(getCountryDisplayName(initialCountryCode, i18n.getLanguage()))}</span>
              </div>
              <svg class="component-icon component-dropdown__trigger-chevron dropdown-trigger__chevron" aria-hidden="true"><use href="/icons.svg#expand_more"></use></svg>
            </button>
            <div class="component-menu-backdrop dropdown-backdrop" data-ref="dropdown-backdrop-edit-pub-country">
              <div class="component-menu component-menu--dropdown component-menu--dropdown-up component-menu--w-full component-menu--h-auto menu-panel menu-panel--dropdown menu-panel--w-full menu-panel--h-auto" data-ref="dropdown-menu-edit-pub-country">
                <div class="component-menu__search menu-panel__search" data-ref="search-wrapper-edit-pub-country">
                  <svg class="component-icon component-menu__search-icon menu-panel__search-icon" aria-hidden="true"><use href="/icons.svg#search"></use></svg>
                  <input class="component-menu__search-input menu-panel__search-input" data-ref="input-search-edit-pub-country" placeholder="${escapeHtml(i18n.t('canvas.secret_country_search'))}" type="text" maxlength="50" autocomplete="off" />
                </div>
                <div class="component-menu__list component-menu__list--scrollable menu-panel__list menu-panel__list--scrollable" data-ref="list-edit-pub-countries"></div>
                <div class="component-menu__empty menu-panel__empty is-hidden" data-ref="empty-edit-pub-countries">${escapeHtml(i18n.t('canvas.secret_country_empty'))}</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `
      : `
      <div class="component-form" data-ref="edit-publication-form">
        <label class="component-form__field">
          <span class="component-form__label">${escapeHtml(i18n.t('canvas.title_label'))}</span>
          <input
            type="text"
            class="component-form__input"
            data-ref="input-edit-publication-title"
            maxlength="120"
            value="${escapeHtml(selectedItem.title || '')}"
            placeholder="${escapeHtml(i18n.t('canvas.title_placeholder'))}"
          />
        </label>
        <label class="component-form__field">
          <span class="component-form__label">${escapeHtml(i18n.t('canvas.link_label'))}</span>
          <input
            type="url"
            class="component-form__input"
            data-ref="input-edit-publication-link"
            maxlength="512"
            value="${escapeHtml(selectedItem.link_url || '')}"
            placeholder="${escapeHtml(i18n.t('canvas.link_placeholder'))}"
          />
        </label>
      </div>
    `;

    const modal = openModal({
      bodyHtml,
      cancelText: i18n.t('common.cancel'),
      confirmClass: 'component-button--black',
      confirmText: i18n.t('common.save'),
      description: i18n.t(isSecretPlacement ? 'publications.edit_secret_modal_desc' : 'publications.edit_logo_modal_desc'),
      onClose: () => {
        if (editCountryDropdown) {
          editCountryDropdown.destroy();
          editCountryDropdown = null;
        }
      },
      onConfirm: async () => {
        const titleEl = modal.backdrop.querySelector<HTMLInputElement | HTMLTextAreaElement>('[data-ref="input-edit-publication-title"]');
        const linkEl = modal.backdrop.querySelector<HTMLInputElement>('[data-ref="input-edit-publication-link"]');
        const anonEl = modal.backdrop.querySelector<HTMLInputElement>('[data-ref="input-edit-publication-anonymous"]');
        const authorEl = modal.backdrop.querySelector<HTMLInputElement>('[data-ref="input-edit-publication-author"]');
        const nextTitle = titleEl?.value.trim() || '';
        const nextLink = isSecretPlacement ? '' : (linkEl?.value.trim() || '');
        const nextAnonymous = Boolean(anonEl?.checked);
        const nextAuthor = nextAnonymous ? '' : (authorEl?.value.trim() || '');

        if (isSecretPlacement && (!nextTitle || nextTitle.length > 2500)) {
          modal.showError(i18n.t('canvas.secret_message_required', { max: (2500).toLocaleString() }));
          return false;
        }

        if (!isSecretPlacement && !isValidOptionalWebUrl(nextLink)) {
          modal.showError(i18n.t('canvas.invalid_link_error'));
          return false;
        }

        modal.clearError();
        modal.setConfirmLoading(true, i18n.t('common.saving'));

        try {
          const updateRes = await patchApi<UpdateUserCanvasDesignResponse>(
            `/api/canvases/my-publications/${encodeURIComponent(selectedItem.uuid)}`,
            isSecretPlacement
              ? {
                  authorName: nextAuthor,
                  countryCode: editCountryCode,
                  isAnonymous: nextAnonymous,
                  title: nextTitle,
                }
              : {
                  linkUrl: nextLink,
                  title: nextTitle,
                }
          );

          if (!updateRes.ok || !updateRes.design) {
            let errorMsg = updateRes.error || i18n.t('publications.edit_error');
            if (updateRes.code === 'MESSAGE_REQUIRED' || updateRes.code === 'MESSAGE_TOO_LONG') {
              errorMsg = i18n.t('canvas.secret_message_required', { max: (2500).toLocaleString() });
            } else if (updateRes.code === 'CONTENT_POLICY_VIOLATION') {
              errorMsg = i18n.t('canvas.moderation_rejected_error');
            } else if (updateRes.code === 'MODERATION_RATE_LIMITED') {
              errorMsg = i18n.t('canvas.moderation_rate_limit_error');
            } else if (updateRes.code === 'MODERATION_COOLDOWN') {
              errorMsg = i18n.t('canvas.moderation_cooldown_error');
            } else if (updateRes.code === 'MODERATION_UNAVAILABLE') {
              errorMsg = i18n.t('canvas.moderation_unavailable_error');
            }
            modal.showError(errorMsg);
            modal.setConfirmLoading(false);
            return false;
          }

          selectedItem.title = updateRes.design.title;
          selectedItem.link_url = updateRes.design.link_url;
          if (isSecretPlacement) {
            selectedItem.author_name = updateRes.design.author_name ?? null;
            selectedItem.country_code = updateRes.design.country_code ?? null;
            selectedItem.is_anonymous = Boolean(updateRes.design.is_anonymous);
          }
          renderTable();
          showToast(i18n.t('publications.edit_success'), 'success');
          return true;
        } catch (err: any) {
          modal.showError(err?.message || i18n.t('publications.edit_error'));
          modal.setConfirmLoading(false);
          return false;
        }
      },
      showCancel: true,
      showConfirm: true,
      size: 'sm',
      title: i18n.t('publications.edit_modal_title'),
    });

    if (isSecretPlacement) {
      const msgEl = modal.backdrop.querySelector<HTMLTextAreaElement>('[data-ref="input-edit-publication-title"]');
      const countEl = modal.backdrop.querySelector<HTMLElement>('[data-ref="edit-secret-char-count"]');
      const anonEl = modal.backdrop.querySelector<HTMLInputElement>('[data-ref="input-edit-publication-anonymous"]');
      const authorFieldEl = modal.backdrop.querySelector<HTMLElement>('[data-ref="edit-publication-author-field"]');
      const countryWrapperEl = modal.backdrop.querySelector<HTMLElement>('[data-ref="dropdown-wrapper-edit-pub-country"]');
      const countryListEl = modal.backdrop.querySelector<HTMLElement>('[data-ref="list-edit-pub-countries"]');
      const countrySearchEl = modal.backdrop.querySelector<HTMLInputElement>('[data-ref="input-search-edit-pub-country"]');
      const countryEmptyEl = modal.backdrop.querySelector<HTMLElement>('[data-ref="empty-edit-pub-countries"]');
      const countryTextEl = modal.backdrop.querySelector<HTMLElement>('[data-ref="edit-pub-country-selected-text"]');

      const renderEditCountryOptions = (filter = '') => {
        if (!countryListEl) return;
        const cleanFilter = filter
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase()
          .trim();
        const options = getCountryOptions(i18n.getLanguage()).filter(
          (opt) => !cleanFilter || opt.searchKey.includes(cleanFilter)
        );
        if (countryEmptyEl) {
          countryEmptyEl.classList.toggle('is-hidden', options.length > 0);
        }
        countryListEl.innerHTML = options
          .map((opt) => {
            const isActive = opt.code === editCountryCode;
            const codeBadgeHtml = opt.code
              ? `<span class="component-menu__item-code">${escapeHtml(opt.code)}</span>`
              : '';
            return `
              <button type="button" class="component-menu__item menu-item${isActive ? ' is-active' : ''}" data-value="${escapeHtml(opt.code)}">
                <svg class="component-icon component-menu__item-icon menu-item__icon" aria-hidden="true"><use href="/icons.svg#language"></use></svg>
                <span class="component-menu__item-text menu-item__text">${escapeHtml(opt.name)}</span>
                ${codeBadgeHtml}
              </button>
            `;
          })
          .join('');
        renderIcons(countryListEl);
      };

      renderEditCountryOptions();

      countrySearchEl?.addEventListener('input', () => {
        renderEditCountryOptions(countrySearchEl.value);
      });

      editCountryDropdown = setupDropdown(countryWrapperEl, {
        onClose: () => {
          if (countrySearchEl) {
            countrySearchEl.value = '';
          }
          renderEditCountryOptions();
        },
        onSelect: (val) => {
          editCountryCode = normalizeCountryCode(val);
          if (countryTextEl) {
            countryTextEl.textContent = getCountryDisplayName(editCountryCode, i18n.getLanguage());
          }
        },
      });

      msgEl?.addEventListener('input', () => {
        if (countEl) {
          countEl.textContent = `${msgEl.value.length.toLocaleString()} / ${(2500).toLocaleString()}`;
        }
      });

      anonEl?.addEventListener('change', () => {
        authorFieldEl?.classList.toggle('is-hidden', Boolean(anonEl.checked));
      });
    }
  });

  deleteBtn?.addEventListener('click', () => {
    const count = selectedUuids.size;
    if (count === 0) return;

    const targetUuids = Array.from(selectedUuids);
    const isSingle = count === 1;

    const modal = openModal({
      bodyHtml: `<div class="component-banner component-banner--danger" data-ref="delete-publication-warning">${escapeHtml(i18n.t('publications.delete_modal_warning'))}</div>`,
      cancelText: i18n.t('common.cancel'),
      confirmClass: 'component-button--danger',
      confirmText: i18n.t('publications.delete_confirm_btn'),
      description: isSingle
        ? i18n.t('publications.delete_modal_desc_single')
        : i18n.t('publications.delete_modal_desc_plural', { count }),
      onConfirm: async () => {
        modal.clearError();
        modal.setConfirmLoading(true, i18n.t('common.saving'));

        try {
          const deleteRes = await deleteApi<DeleteUserCanvasDesignsResponse>('/api/canvases/my-publications', {
            placementUuids: targetUuids,
          });

          if (!deleteRes.ok) {
            modal.showError(deleteRes.error || i18n.t('publications.delete_error'));
            modal.setConfirmLoading(false);
            return false;
          }

          const deletedSet = new Set(deleteRes.deletedUuids || targetUuids);
          items = items.filter((item) => !deletedSet.has(item.uuid));
          deletedSet.forEach((id) => selectedUuids.delete(id));
          renderTable();

          showToast(
            deletedSet.size === 1
              ? i18n.t('publications.delete_success_single')
              : i18n.t('publications.delete_success_plural', { count: deletedSet.size }),
            'success'
          );
          return true;
        } catch (err: any) {
          modal.showError(err?.message || i18n.t('publications.delete_error'));
          modal.setConfirmLoading(false);
          return false;
        }
      },
      showCancel: true,
      showConfirm: true,
      size: 'sm',
      title: isSingle
        ? i18n.t('publications.delete_modal_title_single')
        : i18n.t('publications.delete_modal_title_plural', { count }),
    });
  });

  try {
    const res = await getApi<UserCanvasDesignsResponse>('/api/canvases/my-publications');
    if (!res.ok) {
      if (contentEl) {
        contentEl.innerHTML = `<div class="component-empty-state" data-ref="publications-error">${escapeHtml(i18n.t('publications.load_error'))}</div>`;
      }
      return container;
    }

    items = res.designs || [];
    isPro = Boolean(res.isPro);
    renderTable();
  } catch {
    if (contentEl) {
      contentEl.innerHTML = `<div class="component-empty-state" data-ref="publications-error">${escapeHtml(i18n.t('publications.load_error'))}</div>`;
    }
  }

  return container;
}

export {
  createPublicationsView
};
