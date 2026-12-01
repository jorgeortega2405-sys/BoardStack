import { adminContextService } from '../services/admin-context.service.js';
import { deleteApi, getApi, patchApi } from '../services/api.service.js';
import { escapeHtml, removeEmptyState, renderEmptyState } from '../utils/dom.util.js';
import { i18n } from '../i18n/i18n.service.js';
import { openConfirmModal, openModal } from '../components/modal.component.js';
import { renderIcons } from '../services/icon.service.js';
import { toast } from '../services/toast.service.js';

interface AdminDesignCanvasOption {
  name: string;
  uuid: string;
}

interface AdminDesignItem {
  amount_cents: number;
  canvas_name: string;
  canvas_uuid: string;
  click_count: number;
  completed_at: string | null;
  created_at: string;
  currency: string;
  file_size_bytes: number;
  height: number;
  hidden_at: string | null;
  hidden_reason: string | null;
  hover_count: number;
  is_hidden: boolean;
  link_url: string | null;
  mime_type: string;
  original_filename: string;
  owner_email: string | null;
  owner_username: string | null;
  pixel_count: number;
  redirect_count: number;
  s3_url: string;
  title: string | null;
  user_id: number | null;
  uuid: string;
  width: number;
  x: number;
  y: number;
}

interface AdminDesignsSummary {
  hiddenDesigns: number;
  totalDesigns: number;
  totalPixels: number;
  visibleDesigns: number;
}

type DesignVisibilityFilter = 'all' | 'hidden' | 'visible';

function formatCurrencyCents(cents: number, currency: string): string {
  const code = String(currency || 'usd').toUpperCase();
  const formatted = (Number(cents || 0) / 100).toFixed(2);
  return `$${formatted} ${code}`;
}

function formatDateTime(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function isSafeExternalUrl(rawUrl: string | null | undefined): string | null {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {}
  return null;
}

function buildPreviewUrl(uuid: string): string {
  return `/api/admin/designs/${encodeURIComponent(uuid)}/preview?app=board_app_one`;
}

async function createDesignsView(): Promise<HTMLElement> {
  const container = document.createElement('div');
  container.className = 'component-container component-container--flush-fill';
  container.setAttribute('data-ref', 'admin-designs-layout');

  const scope = adminContextService.getActiveScope();
  const scopeCode = scope?.code || 'global';
  const canManage = Boolean(scope?.permissions.includes('operations:manage'));

  if (scopeCode !== 'board_app_one') {
    container.innerHTML = `
      <div class="component-block component-block--flush" data-ref="designs-card">
        <div class="component-block__header" data-ref="designs-header">
          <div class="component-title-badge" data-ref="designs-title-badge">
            <h1 class="component-title-badge__text" data-ref="designs-title">${escapeHtml(i18n.t('admin.designs.title'))}</h1>
          </div>
        </div>
        <div class="component-block__scrollable" data-ref="designs-scope-empty-host"></div>
      </div>
    `;
    const emptyHost = container.querySelector<HTMLElement>('[data-ref="designs-scope-empty-host"]');
    if (emptyHost) {
      renderEmptyState({
        container: emptyHost,
        dataRef: 'designs-scope-empty-state',
        desc: i18n.t('admin.designs.scope_only_one'),
        isTable: true,
        title: i18n.t('admin.designs.title'),
      });
    }
    renderIcons(container);
    return container;
  }

  const visibilityOptions: Array<{ key: DesignVisibilityFilter; labelKey: string }> = [
    { key: 'all', labelKey: 'admin.designs.filter_all' },
    { key: 'visible', labelKey: 'admin.designs.filter_visible' },
    { key: 'hidden', labelKey: 'admin.designs.filter_hidden' },
  ];

  container.innerHTML = `
    <div class="component-block component-block--flush" data-ref="designs-card">
      <div class="component-block__header" data-ref="designs-header">
        <div class="component-title-badge" data-ref="designs-title-badge">
          <h1 class="component-title-badge__text" data-ref="designs-title">${escapeHtml(i18n.t('admin.designs.title'))}</h1>
        </div>
        <div class="component-block__actions" data-ref="designs-header-actions">
          <div class="component-group component-group--actions is-hidden" data-ref="designs-selection-actions">
            <a
              href="#"
              target="_blank"
              rel="noopener noreferrer"
              class="component-button component-button--h34 component-button--icon-only is-hidden"
              data-ref="btn-selected-open-canvas"
              data-tooltip="${escapeHtml(i18n.t('admin.designs.action_open_canvas'))}"
              aria-label="${escapeHtml(i18n.t('admin.designs.action_open_canvas'))}"
            >
              <svg class="component-icon" aria-hidden="true"><use href="/icons.svg#open_in_new"></use></svg>
            </a>
            <button
              type="button"
              class="component-button component-button--h34"
              data-ref="btn-selected-details"
            >
              <svg class="component-icon" aria-hidden="true"><use href="/icons.svg#info"></use></svg>
              <span>${escapeHtml(i18n.t('admin.designs.action_details'))}</span>
            </button>
            ${canManage ? `
              <button
                type="button"
                class="component-button component-button--h34"
                data-ref="btn-selected-visibility"
              >
                <svg class="component-icon" data-ref="btn-selected-visibility-icon" aria-hidden="true"><use href="/icons.svg#visibility_off"></use></svg>
                <span data-ref="btn-selected-visibility-label"></span>
              </button>
              <button
                type="button"
                class="component-button component-button--h34 component-button--danger"
                data-ref="btn-selected-delete"
              >
                <svg class="component-icon" aria-hidden="true"><use href="/icons.svg#delete"></use></svg>
                <span>${escapeHtml(i18n.t('admin.designs.action_delete'))}</span>
              </button>
            ` : ''}
          </div>
          <div class="component-block__filters" data-ref="designs-summary-pills">
            <span class="component-badge component-badge--neutral component-badge--pill" data-ref="summary-total"></span>
            <span class="component-badge component-badge--success component-badge--pill" data-ref="summary-visible"></span>
            <span class="component-badge component-badge--warning component-badge--pill" data-ref="summary-hidden"></span>
            <span class="component-badge component-badge--info component-badge--pill" data-ref="summary-pixels"></span>
          </div>
        </div>
      </div>

      <div class="component-block__header" data-ref="designs-filter-bar">
        <div class="component-toolbar__search">
          <div class="component-search" data-ref="designs-search-box">
            <div class="component-search__icon">
              <svg class="component-icon" aria-hidden="true"><use href="/icons.svg#search"></use></svg>
            </div>
            <div class="component-search__input-box">
              <input
                type="text"
                class="component-search__input"
                data-ref="designs-search"
                placeholder="${escapeHtml(i18n.t('admin.designs.search_placeholder'))}"
                maxlength="100"
                autocomplete="off"
              />
            </div>
          </div>
        </div>
        <div class="component-block__filters" data-ref="designs-filter-controls">
          <select class="component-input" data-ref="designs-canvas-filter">
            <option value="">${escapeHtml(i18n.t('admin.designs.filter_all_canvases'))}</option>
          </select>
          <div class="component-toggle-pill" data-ref="designs-visibility-tabs">
            ${visibilityOptions.map((opt, idx) => `
              <button
                type="button"
                class="component-tab${idx === 0 ? ' is-active' : ''}"
                data-ref="btn-visibility-${escapeHtml(opt.key)}"
                data-visibility-filter="${escapeHtml(opt.key)}"
              >
                ${escapeHtml(i18n.t(opt.labelKey))}
              </button>
            `).join('')}
          </div>
        </div>
      </div>

      <div class="component-block__scrollable" data-ref="designs-scrollable">
        <div class="component-table-wrapper component-table-wrapper--flush" data-ref="designs-table-wrapper">
          <table class="component-table component-table--flush" data-ref="designs-table">
            <thead>
              <tr>
                <th class="component-table__cell--pl20">${escapeHtml(i18n.t('admin.designs.col_design'))}</th>
                <th>${escapeHtml(i18n.t('admin.designs.col_canvas'))}</th>
                <th>${escapeHtml(i18n.t('admin.designs.col_owner'))}</th>
                <th>${escapeHtml(i18n.t('admin.designs.col_pixels'))}</th>
                <th>${escapeHtml(i18n.t('admin.designs.col_status'))}</th>
                <th class="component-table__cell--pr20">${escapeHtml(i18n.t('admin.designs.col_date'))}</th>
              </tr>
            </thead>
            <tbody data-ref="designs-tbody"></tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  renderIcons(container);

  const searchInput = container.querySelector<HTMLInputElement>('[data-ref="designs-search"]');
  const canvasSelect = container.querySelector<HTMLSelectElement>('[data-ref="designs-canvas-filter"]');
  const visibilityTabs = container.querySelectorAll<HTMLButtonElement>('[data-visibility-filter]');
  const tableWrapper = container.querySelector<HTMLElement>('[data-ref="designs-table-wrapper"]');
  const tableEl = container.querySelector<HTMLElement>('[data-ref="designs-table"]');
  const tbodyEl = container.querySelector<HTMLElement>('[data-ref="designs-tbody"]');
  const selectionActionsEl = container.querySelector<HTMLElement>('[data-ref="designs-selection-actions"]');
  const summaryPillsEl = container.querySelector<HTMLElement>('[data-ref="designs-summary-pills"]');
  const summaryTotalEl = container.querySelector<HTMLElement>('[data-ref="summary-total"]');
  const summaryVisibleEl = container.querySelector<HTMLElement>('[data-ref="summary-visible"]');
  const summaryHiddenEl = container.querySelector<HTMLElement>('[data-ref="summary-hidden"]');
  const summaryPixelsEl = container.querySelector<HTMLElement>('[data-ref="summary-pixels"]');
  const btnOpenSelected = container.querySelector<HTMLAnchorElement>('[data-ref="btn-selected-open-canvas"]');
  const btnDetailsSelected = container.querySelector<HTMLButtonElement>('[data-ref="btn-selected-details"]');
  const btnVisibilitySelected = container.querySelector<HTMLButtonElement>('[data-ref="btn-selected-visibility"]');
  const btnVisibilityLabel = container.querySelector<HTMLElement>('[data-ref="btn-selected-visibility-label"]');
  const btnDeleteSelected = container.querySelector<HTMLButtonElement>('[data-ref="btn-selected-delete"]');

  let appBaseUrl = '';
  let canvasesCache: AdminDesignCanvasOption[] = [];
  let designsCache: AdminDesignItem[] = [];
  let summaryState: AdminDesignsSummary = {
    hiddenDesigns: 0,
    totalDesigns: 0,
    totalPixels: 0,
    visibleDesigns: 0,
  };
  let selectedUuid: string | null = null;
  let activeCanvas = '';
  let activeVisibility: DesignVisibilityFilter = 'all';
  let searchQuery = '';
  let searchTimer: ReturnType<typeof setTimeout> | null = null;

  const getSelectedDesign = (): AdminDesignItem | null => {
    if (!selectedUuid) return null;
    return designsCache.find((d) => d.uuid === selectedUuid) || null;
  };

  const renderSummary = () => {
    if (summaryTotalEl) {
      summaryTotalEl.textContent = i18n.t('admin.designs.summary_total', { count: summaryState.totalDesigns });
    }
    if (summaryVisibleEl) {
      summaryVisibleEl.textContent = i18n.t('admin.designs.summary_visible', { count: summaryState.visibleDesigns });
    }
    if (summaryHiddenEl) {
      summaryHiddenEl.textContent = i18n.t('admin.designs.summary_hidden', { count: summaryState.hiddenDesigns });
    }
    if (summaryPixelsEl) {
      summaryPixelsEl.textContent = i18n.t('admin.designs.summary_pixels', { count: summaryState.totalPixels.toLocaleString() });
    }
  };

  const syncCanvasFilterOptions = () => {
    if (!canvasSelect) return;
    const previousValue = activeCanvas;
    canvasSelect.innerHTML = [
      `<option value="">${escapeHtml(i18n.t('admin.designs.filter_all_canvases'))}</option>`,
      ...canvasesCache.map(
        (canvas) =>
          `<option value="${escapeHtml(canvas.uuid)}">${escapeHtml(canvas.name)}</option>`
      ),
    ].join('');
    canvasSelect.value = canvasesCache.some((c) => c.uuid === previousValue) ? previousValue : '';
    activeCanvas = canvasSelect.value;
  };

  const syncSelectionHeader = () => {
    const selected = getSelectedDesign();
    if (!selected) {
      selectionActionsEl?.classList.add('is-hidden');
      summaryPillsEl?.classList.remove('is-hidden');
      return;
    }

    selectionActionsEl?.classList.remove('is-hidden');
    summaryPillsEl?.classList.add('is-hidden');

    const baseClean = appBaseUrl.replace(/\/+$/, '');
    if (btnOpenSelected) {
      if (baseClean) {
        btnOpenSelected.href = `${baseClean}/c/${encodeURIComponent(selected.canvas_uuid)}`;
        btnOpenSelected.classList.remove('is-hidden');
      } else {
        btnOpenSelected.classList.add('is-hidden');
      }
    }

    if (btnVisibilitySelected && btnVisibilityLabel) {
      const iconUse = btnVisibilitySelected.querySelector<SVGUseElement>('use');
      if (selected.is_hidden) {
        btnVisibilitySelected.classList.remove('component-button--warning');
        btnVisibilitySelected.classList.add('component-button--black');
        btnVisibilityLabel.textContent = i18n.t('admin.designs.action_show');
        if (iconUse) {
          iconUse.setAttribute('href', '/icons.svg#visibility');
        }
      } else {
        btnVisibilitySelected.classList.remove('component-button--black');
        btnVisibilitySelected.classList.add('component-button--warning');
        btnVisibilityLabel.textContent = i18n.t('admin.designs.action_hide');
        if (iconUse) {
          iconUse.setAttribute('href', '/icons.svg#visibility_off');
        }
      }
    }
  };

  const renderRows = () => {
    if (!tbodyEl) return;

    const hasFilters = Boolean(searchQuery || activeCanvas || activeVisibility !== 'all');
    if (designsCache.length === 0) {
      tableEl?.classList.add('is-hidden');
      if (tableWrapper) {
        renderEmptyState({
          container: tableWrapper,
          dataRef: 'designs-empty-state',
          desc: hasFilters
            ? i18n.t('admin.designs.empty_filtered_desc')
            : i18n.t('admin.designs.empty_desc'),
          isTable: true,
          title: hasFilters
            ? i18n.t('admin.designs.empty_filtered_title')
            : i18n.t('admin.designs.empty_title'),
        });
      }
      selectedUuid = null;
      syncSelectionHeader();
      return;
    }

    tableEl?.classList.remove('is-hidden');
    if (tableWrapper) {
      removeEmptyState(tableWrapper, 'designs-empty-state');
    }

    tbodyEl.innerHTML = designsCache
      .map((design) => {
        const displayTitle = design.title || i18n.t('admin.designs.untitled');
        const ownerName = design.owner_username || i18n.t('admin.designs.unknown_owner');
        const ownerEmail = design.owner_email || '—';
        const statusBadgeClass = design.is_hidden ? 'component-badge--warning' : 'component-badge--success';
        const statusLabel = design.is_hidden
          ? i18n.t('admin.designs.status_hidden')
          : i18n.t('admin.designs.status_visible');
        const reasonTooltip = design.is_hidden && design.hidden_reason
          ? `data-tooltip="${escapeHtml(i18n.t('admin.designs.hidden_reason_prefix', { reason: design.hidden_reason }))}"`
          : '';
        const isSelected = selectedUuid === design.uuid;

        return `
          <tr
            data-ref="design-row-${escapeHtml(design.uuid)}"
            data-design-uuid="${escapeHtml(design.uuid)}"
            data-selectable="true"
            class="${isSelected ? 'is-selected' : ''}"
          >
            <td class="component-table__cell--pl20">
              <div class="component-table__design">
                <div class="component-thumb">
                  <img
                    class="component-thumb__img"
                    loading="lazy"
                    src="${escapeHtml(buildPreviewUrl(design.uuid))}"
                    alt="${escapeHtml(displayTitle)}"
                  />
                </div>
                <div class="component-table__design-info">
                  <div class="component-table__primary">${escapeHtml(displayTitle)}</div>
                  <div class="component-table__design-meta">${escapeHtml(`${design.original_filename} · ${design.width} × ${design.height} px`)}</div>
                </div>
              </div>
            </td>
            <td>
              <div class="component-table__primary">${escapeHtml(design.canvas_name)}</div>
              <div class="component-table__design-canvas">${escapeHtml(`(${design.x}, ${design.y})`)}</div>
            </td>
            <td>
              <div class="component-table__primary">${escapeHtml(ownerName)}</div>
              <div class="component-table__subtext">${escapeHtml(ownerEmail)}</div>
            </td>
            <td>
              <div class="component-table__primary">${escapeHtml(design.pixel_count.toLocaleString())}</div>
              <div class="component-table__subtext">${escapeHtml(formatCurrencyCents(design.amount_cents, design.currency))}</div>
            </td>
            <td>
              <span class="component-badge component-badge--pill ${statusBadgeClass}" ${reasonTooltip}>${escapeHtml(statusLabel)}</span>
            </td>
            <td class="component-table__cell--pr20">
              <div class="component-table__subtext">${escapeHtml(formatDateTime(design.completed_at || design.created_at))}</div>
            </td>
          </tr>
        `;
      })
      .join('');

    syncSelectionHeader();
  };

  const loadDesigns = async () => {
    const params = new URLSearchParams({ app: 'board_app_one' });
    if (activeCanvas) params.set('canvas', activeCanvas);
    if (activeVisibility !== 'all') params.set('visibility', activeVisibility);
    if (searchQuery) params.set('search', searchQuery);

    try {
      const res = await getApi<{
        appBaseUrl?: string;
        canvases?: AdminDesignCanvasOption[];
        designs?: AdminDesignItem[];
        ok?: boolean;
        summary?: AdminDesignsSummary;
      }>(`/api/admin/designs?${params.toString()}`);

      if (res.ok && Array.isArray(res.designs)) {
        appBaseUrl = res.appBaseUrl || '';
        canvasesCache = Array.isArray(res.canvases) ? res.canvases : [];
        designsCache = res.designs;
        if (res.summary) {
          summaryState = res.summary;
        }
        if (selectedUuid && !designsCache.some((d) => d.uuid === selectedUuid)) {
          selectedUuid = null;
        }
        syncCanvasFilterOptions();
        renderSummary();
        renderRows();
      } else {
        toast.error(i18n.t('admin.designs.load_error'));
      }
    } catch {
      toast.error(i18n.t('admin.designs.load_error'));
    }
  };

  const openDesignDetailsModal = (design: AdminDesignItem) => {
    const displayTitle = design.title || i18n.t('admin.designs.untitled');
    const ownerLabel = design.owner_username
      ? `${design.owner_username}${design.owner_email ? ` (${design.owner_email})` : ''}`
      : (design.owner_email || i18n.t('admin.designs.unknown_owner'));
    const safeLink = isSafeExternalUrl(design.link_url);
    const safeOriginalFile = isSafeExternalUrl(design.s3_url);
    const statusLabel = design.is_hidden
      ? i18n.t('admin.designs.status_hidden')
      : i18n.t('admin.designs.status_visible');
    const statsText = i18n.t('admin.designs.stats_format', {
      clicks: design.click_count,
      hovers: design.hover_count,
      redirects: design.redirect_count,
    });

    const bodyHtml = `
      <div class="component-design-preview-stage" data-ref="design-details-preview-stage">
        <div class="component-thumb component-thumb--lg">
          <img
            class="component-thumb__img"
            src="${escapeHtml(buildPreviewUrl(design.uuid))}"
            alt="${escapeHtml(displayTitle)}"
          />
        </div>
      </div>
      <div class="component-form-stack" data-ref="design-details-meta">
        <div class="component-kv-row">
          <span class="component-form-label">${escapeHtml(i18n.t('admin.designs.field_title'))}</span>
          <span>${escapeHtml(displayTitle)}</span>
        </div>
        <div class="component-kv-row">
          <span class="component-form-label">${escapeHtml(i18n.t('admin.designs.field_canvas'))}</span>
          <span>${escapeHtml(design.canvas_name)}</span>
        </div>
        <div class="component-kv-row">
          <span class="component-form-label">${escapeHtml(i18n.t('admin.designs.field_owner'))}</span>
          <span>${escapeHtml(ownerLabel)}</span>
        </div>
        <div class="component-kv-row">
          <span class="component-form-label">${escapeHtml(i18n.t('admin.designs.field_position'))}</span>
          <span>${escapeHtml(`(${design.x}, ${design.y})`)}</span>
        </div>
        <div class="component-kv-row">
          <span class="component-form-label">${escapeHtml(i18n.t('admin.designs.field_dimensions'))}</span>
          <span>${escapeHtml(`${design.width} × ${design.height} px`)}</span>
        </div>
        <div class="component-kv-row">
          <span class="component-form-label">${escapeHtml(i18n.t('admin.designs.field_pixels'))}</span>
          <span>${escapeHtml(design.pixel_count.toLocaleString())}</span>
        </div>
        <div class="component-kv-row">
          <span class="component-form-label">${escapeHtml(i18n.t('admin.designs.field_amount'))}</span>
          <span>${escapeHtml(formatCurrencyCents(design.amount_cents, design.currency))}</span>
        </div>
        <div class="component-kv-row">
          <span class="component-form-label">${escapeHtml(i18n.t('admin.designs.field_stats'))}</span>
          <span>${escapeHtml(statsText)}</span>
        </div>
        <div class="component-kv-row">
          <span class="component-form-label">${escapeHtml(i18n.t('admin.designs.field_link'))}</span>
          ${safeLink
            ? `<a href="${escapeHtml(safeLink)}" target="_blank" rel="noopener noreferrer">${escapeHtml(safeLink)}</a>`
            : `<span>${escapeHtml(i18n.t('admin.designs.no_link'))}</span>`}
        </div>
        <div class="component-kv-row">
          <span class="component-form-label">${escapeHtml(i18n.t('admin.designs.field_filename'))}</span>
          ${safeOriginalFile
            ? `<a href="${escapeHtml(safeOriginalFile)}" target="_blank" rel="noopener noreferrer">${escapeHtml(design.original_filename)}</a>`
            : `<span>${escapeHtml(design.original_filename)}</span>`}
        </div>
        <div class="component-kv-row">
          <span class="component-form-label">${escapeHtml(i18n.t('admin.designs.field_status'))}</span>
          <span>${escapeHtml(statusLabel)}</span>
        </div>
        ${design.is_hidden && design.hidden_reason ? `
          <div class="component-kv-row">
            <span class="component-form-label">${escapeHtml(i18n.t('admin.designs.field_hidden_reason'))}</span>
            <span>${escapeHtml(design.hidden_reason)}</span>
          </div>
        ` : ''}
        <div class="component-kv-row">
          <span class="component-form-label">${escapeHtml(i18n.t('admin.designs.field_created_at'))}</span>
          <span>${escapeHtml(formatDateTime(design.completed_at || design.created_at))}</span>
        </div>
      </div>
    `;

    openModal({
      bodyHtml,
      confirmText: i18n.t('common.close'),
      showCancel: false,
      size: 'md',
      title: i18n.t('admin.designs.modal_details_title'),
    });
  };

  const openHideDesignModal = (design: AdminDesignItem) => {
    const displayTitle = design.title || i18n.t('admin.designs.untitled');
    const bodyHtml = `
      <div class="component-form-stack" data-ref="design-hide-form">
        <div class="component-form-group">
          <label class="component-form-label" for="field-design-hide-reason">${escapeHtml(i18n.t('admin.designs.modal_hide_reason_label'))}</label>
          <textarea
            id="field-design-hide-reason"
            class="component-input"
            rows="3"
            maxlength="255"
            data-ref="input-design-hide-reason"
            placeholder="${escapeHtml(i18n.t('admin.designs.modal_hide_reason_placeholder'))}"
          ></textarea>
        </div>
      </div>
    `;

    openModal({
      bodyHtml,
      confirmClass: 'component-button--warning',
      confirmText: i18n.t('admin.designs.modal_hide_confirm'),
      description: i18n.t('admin.designs.modal_hide_desc', { title: displayTitle }),
      onConfirm: async (modal) => {
        const reasonInput = modal.body.querySelector<HTMLTextAreaElement>('[data-ref="input-design-hide-reason"]');
        const reason = (reasonInput?.value || '').trim();
        const res = await patchApi<{ error?: string; message?: string; ok?: boolean }>(
          `/api/admin/designs/${encodeURIComponent(design.uuid)}/visibility?app=board_app_one`,
          { isHidden: true, reason }
        );
        if (!res.ok) {
          modal.showError(res.message || res.error || i18n.t('admin.designs.action_error'));
          return false;
        }
        toast.success(i18n.t('admin.designs.toast_hidden'));
        await loadDesigns();
        return true;
      },
      size: 'sm',
      title: i18n.t('admin.designs.modal_hide_title'),
    });
  };

  const openShowDesignModal = (design: AdminDesignItem) => {
    const displayTitle = design.title || i18n.t('admin.designs.untitled');
    openConfirmModal({
      confirmText: i18n.t('admin.designs.modal_show_confirm'),
      description: i18n.t('admin.designs.modal_show_desc', { title: displayTitle }),
      isDanger: false,
      onConfirm: async () => {
        const res = await patchApi<{ error?: string; message?: string; ok?: boolean }>(
          `/api/admin/designs/${encodeURIComponent(design.uuid)}/visibility?app=board_app_one`,
          { isHidden: false }
        );
        if (!res.ok) {
          toast.error(res.message || res.error || i18n.t('admin.designs.action_error'));
          return false;
        }
        toast.success(i18n.t('admin.designs.toast_shown'));
        await loadDesigns();
        return true;
      },
      title: i18n.t('admin.designs.modal_show_title'),
    });
  };

  const openDeleteDesignModal = (design: AdminDesignItem) => {
    const displayTitle = design.title || i18n.t('admin.designs.untitled');
    openConfirmModal({
      confirmText: i18n.t('admin.designs.modal_delete_confirm'),
      description: i18n.t('admin.designs.modal_delete_desc', { title: displayTitle }),
      isDanger: true,
      onConfirm: async () => {
        const res = await deleteApi<{ error?: string; message?: string; ok?: boolean }>(
          `/api/admin/designs/${encodeURIComponent(design.uuid)}?app=board_app_one`
        );
        if (!res.ok) {
          toast.error(res.message || res.error || i18n.t('admin.designs.delete_error'));
          return false;
        }
        selectedUuid = null;
        toast.success(i18n.t('admin.designs.toast_deleted'));
        await loadDesigns();
        return true;
      },
      title: i18n.t('admin.designs.modal_delete_title'),
    });
  };

  searchInput?.addEventListener('input', () => {
    const value = searchInput.value.trim();
    if (searchTimer) {
      clearTimeout(searchTimer);
    }
    searchTimer = setTimeout(() => {
      searchQuery = value;
      void loadDesigns();
    }, 250);
  });

  canvasSelect?.addEventListener('change', () => {
    activeCanvas = canvasSelect.value;
    void loadDesigns();
  });

  visibilityTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      const nextFilter = (tab.getAttribute('data-visibility-filter') || 'all') as DesignVisibilityFilter;
      if (nextFilter === activeVisibility) return;
      activeVisibility = nextFilter;
      visibilityTabs.forEach((btn) => btn.classList.toggle('is-active', btn === tab));
      void loadDesigns();
    });
  });

  tbodyEl?.addEventListener('click', (e: MouseEvent) => {
    const row = (e.target as HTMLElement | null)?.closest<HTMLTableRowElement>('tr[data-design-uuid]');
    if (!row) return;
    const uuid = row.getAttribute('data-design-uuid');
    if (!uuid) return;
    selectedUuid = selectedUuid === uuid ? null : uuid;
    renderRows();
  });

  const handleDocumentKeyDown = (e: KeyboardEvent) => {
    if (!container.isConnected) {
      document.removeEventListener('keydown', handleDocumentKeyDown);
      return;
    }
    if (e.key === 'Escape' && selectedUuid !== null) {
      selectedUuid = null;
      renderRows();
    }
  };
  document.addEventListener('keydown', handleDocumentKeyDown);

  btnDetailsSelected?.addEventListener('click', () => {
    const selected = getSelectedDesign();
    if (!selected) return;
    openDesignDetailsModal(selected);
  });

  btnVisibilitySelected?.addEventListener('click', () => {
    const selected = getSelectedDesign();
    if (!selected) return;
    if (selected.is_hidden) {
      openShowDesignModal(selected);
    } else {
      openHideDesignModal(selected);
    }
  });

  btnDeleteSelected?.addEventListener('click', () => {
    const selected = getSelectedDesign();
    if (!selected) return;
    openDeleteDesignModal(selected);
  });

  await loadDesigns();

  return container;
}

export {
  createDesignsView
};
