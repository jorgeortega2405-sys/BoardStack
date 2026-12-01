import { adminContextService } from '../services/admin-context.service.js';
import { escapeHtml, removeEmptyState, renderEmptyState } from '../utils/dom.util.js';
import { getApi, patchApi, postApi } from '../services/api.service.js';
import { i18n } from '../i18n/i18n.service.js';
import { openConfirmModal, openModal } from '../components/modal.component.js';
import { renderIcons } from '../services/icon.service.js';
import { toast } from '../services/toast.service.js';

interface AdminCanvasItem {
  background_color: string;
  created_at: string;
  description: string | null;
  height: number;
  id: number;
  is_active: boolean;
  is_public: boolean;
  name: string;
  placed_pixels: number;
  placement_count: number;
  price_per_pixel_cents: number;
  revenue_cents: number;
  updated_at: string;
  uuid: string;
  width: number;
}

function normalizeHexColorInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!/^#[0-9a-f]{6}$/i.test(trimmed)) {
    return null;
  }
  return trimmed.toUpperCase();
}

function formatUsdCents(cents: number): string {
  return `$${(Number(cents || 0) / 100).toFixed(2)}`;
}

async function createCanvasesView(): Promise<HTMLElement> {
  const container = document.createElement('div');
  container.className = 'component-container component-container--flush-fill';
  container.setAttribute('data-ref', 'admin-canvases-layout');

  const scope = adminContextService.getActiveScope();
  const scopeCode = scope?.code || 'board_app_one';
  const canManageCanvases = Boolean(scope?.permissions.includes('operations:manage'));

  container.innerHTML = `
    <div class="component-block component-block--flush" data-ref="canvases-card">
      <div class="component-block__header" data-ref="canvases-header">
        <div class="component-title-badge" data-ref="canvases-title-badge">
          <h1 class="component-title-badge__text" data-ref="canvases-title">${escapeHtml(i18n.t('seo.canvases_title'))}</h1>
        </div>
        <div class="component-block__actions" data-ref="canvases-header-actions">
          <div class="component-group component-group--actions is-hidden" data-ref="canvases-selection-actions">
            <a
              href="#"
              target="_blank"
              rel="noopener noreferrer"
              class="component-button component-button--h34 component-button--icon-only is-hidden"
              data-ref="btn-selected-open-canvas"
              data-tooltip="${escapeHtml(i18n.t('admin.canvases.action_open'))}"
              aria-label="${escapeHtml(i18n.t('admin.canvases.action_open'))}"
            >
              <svg class="component-icon" aria-hidden="true"><use href="/icons.svg#open_in_new"></use></svg>
            </a>
            ${canManageCanvases ? `
              <button
                type="button"
                class="component-button component-button--h34 component-button--icon-only"
                data-ref="btn-selected-edit-canvas"
                data-tooltip="${escapeHtml(i18n.t('admin.canvases.action_edit'))}"
                aria-label="${escapeHtml(i18n.t('admin.canvases.action_edit'))}"
              >
                <svg class="component-icon" aria-hidden="true"><use href="/icons.svg#edit"></use></svg>
              </button>
              <button
                type="button"
                class="component-button component-button--h34 component-button--danger"
                data-ref="btn-selected-toggle-canvas"
              >
                <span data-ref="btn-selected-toggle-label"></span>
              </button>
            ` : ''}
          </div>
          ${canManageCanvases ? `
            <button type="button" class="component-button component-button--h34 component-button--black" data-ref="btn-create-canvas">
              <svg class="component-icon" aria-hidden="true"><use href="/icons.svg#add"></use></svg>
              <span>${escapeHtml(i18n.t('admin.canvases.action_create'))}</span>
            </button>
          ` : ''}
        </div>
      </div>

      <div class="component-block__scrollable" data-ref="canvases-scrollable">
        <div class="component-table-wrapper component-table-wrapper--flush" data-ref="canvases-table-wrapper">
          <table class="component-table component-table--flush" data-ref="canvases-table">
            <thead>
              <tr>
                <th class="component-table__cell--pl20">${escapeHtml(i18n.t('admin.canvases.col_canvas'))}</th>
                <th>${escapeHtml(i18n.t('admin.canvases.col_dimensions'))}</th>
                <th>${escapeHtml(i18n.t('admin.canvases.col_price'))}</th>
                <th>${escapeHtml(i18n.t('admin.canvases.col_visibility'))}</th>
                <th class="component-table__cell--pr20">${escapeHtml(i18n.t('admin.canvases.col_status'))}</th>
              </tr>
            </thead>
            <tbody data-ref="canvases-tbody"></tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  renderIcons(container);

  const tableWrapper = container.querySelector<HTMLElement>('[data-ref="canvases-table-wrapper"]');
  const tableEl = container.querySelector<HTMLElement>('[data-ref="canvases-table"]');
  const tbodyEl = container.querySelector<HTMLElement>('[data-ref="canvases-tbody"]');
  const selectionActionsEl = container.querySelector<HTMLElement>('[data-ref="canvases-selection-actions"]');
  const btnOpenSelected = container.querySelector<HTMLAnchorElement>('[data-ref="btn-selected-open-canvas"]');
  const btnEditSelected = container.querySelector<HTMLButtonElement>('[data-ref="btn-selected-edit-canvas"]');
  const btnToggleSelected = container.querySelector<HTMLButtonElement>('[data-ref="btn-selected-toggle-canvas"]');
  const btnToggleLabel = container.querySelector<HTMLElement>('[data-ref="btn-selected-toggle-label"]');
  const btnCreate = container.querySelector<HTMLButtonElement>('[data-ref="btn-create-canvas"]');

  let canvasesCache: AdminCanvasItem[] = [];
  let appBaseUrl = '';
  let selectedUuid: string | null = null;

  const getSelectedCanvas = (): AdminCanvasItem | null => {
    if (!selectedUuid) return null;
    return canvasesCache.find((c) => c.uuid === selectedUuid) || null;
  };

  const syncSelectionHeader = () => {
    const selected = getSelectedCanvas();
    if (!selected) {
      selectionActionsEl?.classList.add('is-hidden');
      btnCreate?.classList.remove('is-hidden');
      return;
    }

    selectionActionsEl?.classList.remove('is-hidden');
    btnCreate?.classList.add('is-hidden');

    const baseClean = appBaseUrl.replace(/\/+$/, '');
    if (btnOpenSelected) {
      if (baseClean) {
        btnOpenSelected.href = `${baseClean}/c/${encodeURIComponent(selected.uuid)}`;
        btnOpenSelected.classList.remove('is-hidden');
      } else {
        btnOpenSelected.classList.add('is-hidden');
      }
    }

    if (btnToggleSelected && btnToggleLabel) {
      if (selected.is_active) {
        btnToggleSelected.classList.remove('component-button--black');
        btnToggleSelected.classList.add('component-button--danger');
        btnToggleLabel.textContent = i18n.t('admin.canvases.action_disable');
      } else {
        btnToggleSelected.classList.remove('component-button--danger');
        btnToggleSelected.classList.add('component-button--black');
        btnToggleLabel.textContent = i18n.t('admin.canvases.action_enable');
      }
    }
  };

  const openCanvasFormModal = (existingCanvas: AdminCanvasItem | null) => {
    const isEdit = existingCanvas !== null;
    const initialName = existingCanvas?.name || '';
    const initialDesc = existingCanvas?.description || '';
    const initialWidth = existingCanvas?.width ?? 100;
    const initialHeight = existingCanvas?.height ?? 100;
    const initialPriceUsd = ((existingCanvas?.price_per_pixel_cents ?? 50) / 100).toFixed(2);
    const initialColor = normalizeHexColorInput(existingCanvas?.background_color || '#FFFFFF') || '#FFFFFF';
    const initialPublic = existingCanvas ? existingCanvas.is_public : true;
    const initialActive = existingCanvas ? existingCanvas.is_active : true;

    const bodyHtml = `
      <div class="component-form-stack" data-ref="canvas-form-stack">
        <label class="component-form-group">
          <span class="component-form-label">${escapeHtml(i18n.t('admin.canvases.field_name'))}</span>
          <input
            type="text"
            class="component-input"
            data-ref="input-canvas-name"
            maxlength="120"
            value="${escapeHtml(initialName)}"
            placeholder="${escapeHtml(i18n.t('admin.canvases.field_name_placeholder'))}"
          />
        </label>

        <label class="component-form-group">
          <span class="component-form-label">${escapeHtml(i18n.t('admin.canvases.field_description'))}</span>
          <textarea
            class="component-textarea"
            data-ref="input-canvas-description"
            maxlength="1000"
            placeholder="${escapeHtml(i18n.t('admin.canvases.field_description_placeholder'))}"
          >${escapeHtml(initialDesc)}</textarea>
        </label>

        <div class="component-form-row">
          <label class="component-form-group">
            <span class="component-form-label">${escapeHtml(i18n.t('admin.canvases.field_width'))}</span>
            <input type="number" class="component-input" data-ref="input-canvas-width" min="10" max="2000" step="1" value="${escapeHtml(String(initialWidth))}" />
          </label>
          <label class="component-form-group">
            <span class="component-form-label">${escapeHtml(i18n.t('admin.canvases.field_height'))}</span>
            <input type="number" class="component-input" data-ref="input-canvas-height" min="10" max="2000" step="1" value="${escapeHtml(String(initialHeight))}" />
          </label>
        </div>

        <div class="component-form-row">
          <label class="component-form-group">
            <span class="component-form-label">${escapeHtml(i18n.t('admin.canvases.field_price_usd'))}</span>
            <input type="number" class="component-input" data-ref="input-canvas-price" min="0.01" max="1000" step="0.01" value="${escapeHtml(initialPriceUsd)}" />
          </label>
          <label class="component-form-group">
            <span class="component-form-label">${escapeHtml(i18n.t('admin.canvases.field_bg_color'))}</span>
            <input type="text" class="component-input" data-ref="input-canvas-color" maxlength="7" value="${escapeHtml(initialColor)}" placeholder="#FFFFFF" />
          </label>
        </div>

        <label class="component-checkbox-row">
          <input type="checkbox" class="component-checkbox" data-ref="input-canvas-public" ${initialPublic ? 'checked' : ''} />
          <span>${escapeHtml(i18n.t('admin.canvases.field_public'))}</span>
        </label>

        <label class="component-checkbox-row">
          <input type="checkbox" class="component-checkbox" data-ref="input-canvas-active" ${initialActive ? 'checked' : ''} />
          <span>${escapeHtml(i18n.t('admin.canvases.field_active'))}</span>
        </label>
      </div>
    `;

    openModal({
      bodyHtml,
      cancelText: i18n.t('common.cancel'),
      confirmText: isEdit ? i18n.t('admin.canvases.modal_edit_btn') : i18n.t('admin.canvases.modal_create_btn'),
      onConfirm: async (inst) => {
        inst.clearError();
        const nameVal = inst.body.querySelector<HTMLInputElement>('[data-ref="input-canvas-name"]')?.value.trim() || '';
        const descVal = inst.body.querySelector<HTMLTextAreaElement>('[data-ref="input-canvas-description"]')?.value.trim() || '';
        const widthVal = Number(inst.body.querySelector<HTMLInputElement>('[data-ref="input-canvas-width"]')?.value);
        const heightVal = Number(inst.body.querySelector<HTMLInputElement>('[data-ref="input-canvas-height"]')?.value);
        const priceUsdVal = Number(inst.body.querySelector<HTMLInputElement>('[data-ref="input-canvas-price"]')?.value);
        const colorRaw = inst.body.querySelector<HTMLInputElement>('[data-ref="input-canvas-color"]')?.value || '';
        const isPublicVal = Boolean(inst.body.querySelector<HTMLInputElement>('[data-ref="input-canvas-public"]')?.checked);
        const isActiveVal = Boolean(inst.body.querySelector<HTMLInputElement>('[data-ref="input-canvas-active"]')?.checked);

        if (nameVal.length < 2 || nameVal.length > 120) {
          inst.showError(i18n.t('admin.canvases.error_invalid_name'));
          return false;
        }
        if (!Number.isInteger(widthVal) || !Number.isInteger(heightVal) || widthVal < 10 || heightVal < 10 || widthVal > 2000 || heightVal > 2000) {
          inst.showError(i18n.t('admin.canvases.error_invalid_dimensions'));
          return false;
        }
        const priceCents = Math.round(priceUsdVal * 100);
        if (!Number.isFinite(priceUsdVal) || priceCents < 1 || priceCents > 100000) {
          inst.showError(i18n.t('admin.canvases.error_invalid_price'));
          return false;
        }
        const normalizedColor = normalizeHexColorInput(colorRaw);
        if (!normalizedColor) {
          inst.showError(i18n.t('admin.canvases.error_invalid_color'));
          return false;
        }

        const payload = {
          backgroundColor: normalizedColor,
          description: descVal,
          height: heightVal,
          isActive: isActiveVal,
          isPublic: isPublicVal,
          name: nameVal,
          pricePerPixelCents: priceCents,
          width: widthVal,
        };

        inst.setConfirmLoading(true);
        try {
          const endpoint = isEdit && existingCanvas
            ? `/api/admin/canvases/${encodeURIComponent(existingCanvas.uuid)}?app=${encodeURIComponent(scopeCode)}`
            : `/api/admin/canvases?app=${encodeURIComponent(scopeCode)}`;

          const res = isEdit
            ? await patchApi<{ message?: string; ok?: boolean }>(endpoint, payload)
            : await postApi<{ message?: string; ok?: boolean }>(endpoint, payload);

          if (!res.ok) {
            inst.showError(res.message || i18n.t('common.error'));
            inst.setConfirmLoading(false);
            return false;
          }

          toast.success(isEdit ? i18n.t('admin.canvases.updated_success') : i18n.t('admin.canvases.created_success'));
          await loadCanvases();
          return true;
        } catch {
          inst.showError(i18n.t('common.error'));
          inst.setConfirmLoading(false);
          return false;
        }
      },
      size: 'sm',
      title: isEdit ? i18n.t('admin.canvases.modal_edit_title') : i18n.t('admin.canvases.modal_create_title'),
    });
  };

  const renderRows = () => {
    if (!tbodyEl) return;

    if (canvasesCache.length === 0) {
      tableEl?.classList.add('is-hidden');
      if (tableWrapper) {
        renderEmptyState({
          container: tableWrapper,
          dataRef: 'canvases-empty-state',
          desc: i18n.t('admin.canvases.empty_desc'),
          isTable: true,
          title: i18n.t('admin.canvases.empty_title'),
        });
      }
      selectedUuid = null;
      syncSelectionHeader();
      return;
    }

    tableEl?.classList.remove('is-hidden');
    if (tableWrapper) {
      removeEmptyState(tableWrapper, 'canvases-empty-state');
    }

    tbodyEl.innerHTML = canvasesCache.map((canvas) => {
      const safeColor = normalizeHexColorInput(canvas.background_color) || '#FFFFFF';
      const statusBadgeClass = canvas.is_active ? 'component-badge--success' : 'component-badge--danger';
      const statusLabel = canvas.is_active ? i18n.t('admin.canvases.status_active') : i18n.t('admin.canvases.status_inactive');
      const visibilityBadgeClass = canvas.is_public ? 'component-badge--info' : 'component-badge--neutral';
      const visibilityLabel = canvas.is_public ? i18n.t('admin.canvases.visibility_public') : i18n.t('admin.canvases.visibility_hidden');
      const isSelected = selectedUuid === canvas.uuid;

      return `
        <tr data-ref="canvas-row-${escapeHtml(canvas.uuid)}" data-canvas-uuid="${escapeHtml(canvas.uuid)}" data-selectable="true" class="${isSelected ? 'is-selected' : ''}">
          <td class="component-table__cell--pl20">
            <div class="component-canvas-cell">
              <span class="component-color-dot" aria-hidden="true">
                <svg viewBox="0 0 28 28"><rect width="28" height="28" fill="${escapeHtml(safeColor)}"></rect></svg>
              </span>
              <div>
                <div class="component-table__primary">${escapeHtml(canvas.name)}</div>
                <div class="component-table__subtext">${escapeHtml(canvas.description || canvas.uuid)}</div>
              </div>
            </div>
          </td>
          <td>
            <div class="component-table__primary">${escapeHtml(`${canvas.width} × ${canvas.height} px`)}</div>
            <div class="component-table__subtext">${escapeHtml(i18n.t('admin.canvases.occupancy_meta', { logos: canvas.placement_count, placed: canvas.placed_pixels }))}</div>
          </td>
          <td>
            <span class="component-badge component-badge--neutral component-badge--pill">${escapeHtml(`${formatUsdCents(canvas.price_per_pixel_cents)} USD`)}</span>
          </td>
          <td>
            <span class="component-badge component-badge--pill ${visibilityBadgeClass}">${escapeHtml(visibilityLabel)}</span>
          </td>
          <td class="component-table__cell--pr20">
            <span class="component-badge component-badge--pill ${statusBadgeClass}">${escapeHtml(statusLabel)}</span>
          </td>
        </tr>
      `;
    }).join('');

    syncSelectionHeader();
  };

  const loadCanvases = async () => {
    try {
      const res = await getApi<{
        appBaseUrl?: string;
        canvases?: AdminCanvasItem[];
        ok?: boolean;
      }>(`/api/admin/canvases?app=${encodeURIComponent(scopeCode)}`);

      if (res.ok && Array.isArray(res.canvases)) {
        canvasesCache = res.canvases;
        appBaseUrl = res.appBaseUrl || '';
        if (selectedUuid && !canvasesCache.some((c) => c.uuid === selectedUuid)) {
          selectedUuid = null;
        }
        renderRows();
      }
    } catch {
      toast.error(i18n.t('common.error'));
    }
  };

  tbodyEl?.addEventListener('click', (e: MouseEvent) => {
    const row = (e.target as HTMLElement | null)?.closest<HTMLTableRowElement>('tr[data-canvas-uuid]');
    if (!row) return;
    const uuid = row.getAttribute('data-canvas-uuid');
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

  btnCreate?.addEventListener('click', () => {
    openCanvasFormModal(null);
  });

  btnEditSelected?.addEventListener('click', () => {
    const selected = getSelectedCanvas();
    if (!selected) return;
    openCanvasFormModal(selected);
  });

  btnToggleSelected?.addEventListener('click', () => {
    const selected = getSelectedCanvas();
    if (!selected) return;
    const nextActive = !selected.is_active;

    openConfirmModal({
      confirmText: nextActive ? i18n.t('admin.canvases.action_enable') : i18n.t('admin.canvases.action_disable'),
      description: nextActive
        ? i18n.t('admin.canvases.confirm_enable_desc', { name: selected.name })
        : i18n.t('admin.canvases.confirm_disable_desc', { name: selected.name }),
      isDanger: !nextActive,
      onConfirm: async () => {
        const res = await patchApi<{ message?: string; ok?: boolean }>(
          `/api/admin/canvases/${encodeURIComponent(selected.uuid)}/status?app=${encodeURIComponent(scopeCode)}`,
          { isActive: nextActive }
        );
        if (!res.ok) {
          toast.error(res.message || i18n.t('common.error'));
          return false;
        }
        toast.success(nextActive ? i18n.t('admin.canvases.enabled_success') : i18n.t('admin.canvases.disabled_success'));
        await loadCanvases();
        return true;
      },
      title: nextActive ? i18n.t('admin.canvases.confirm_enable_title') : i18n.t('admin.canvases.confirm_disable_title'),
    });
  });

  await loadCanvases();

  return container;
}

export {
  createCanvasesView
};
