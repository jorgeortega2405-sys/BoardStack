import { deleteApi, getApi, patchApi } from '../services/api.service.js';
import type {
  DeleteUserCanvasDesignsResponse,
  UpdateUserCanvasDesignResponse,
  UserCanvasDesignItem,
  UserCanvasDesignsResponse,
} from '../types/canvas.types.js';
import { escapeHtml } from '../utils/dom.util.js';
import { i18n } from '../i18n/i18n.service.js';
import { openModal } from '../components/modal.component.js';
import { renderIcons } from '../services/icon.service.js';
import { showToast } from '../services/toast.service.js';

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

async function createDesignsView(navigate?: (path: string) => void): Promise<HTMLElement> {
  const container = document.createElement('div');
  container.className = 'component-container component-container--flush-fill';
  container.setAttribute('data-ref', 'designs-layout');

  container.innerHTML = `
    <div class="component-block component-block--flush" data-ref="designs-card">
      <div class="component-block__header" data-ref="designs-header">
        <div class="component-title-badge" data-ref="designs-title-badge">
          <h1 class="component-title-badge__text" data-ref="designs-title">${escapeHtml(i18n.t('designs.title'))}</h1>
          <span class="component-badge component-badge--neutral component-badge--sm is-hidden" data-ref="designs-selection-count"></span>
        </div>
        <div class="component-block__actions" data-ref="designs-header-actions">
          <div class="component-group component-group--actions is-hidden" data-ref="designs-selection-toolbar">
            <button type="button" class="component-button component-button--h34 component-button--icon-only" data-ref="btn-designs-export-pdf" data-tooltip="${escapeHtml(i18n.t('designs.export_pdf_btn'))}" aria-label="${escapeHtml(i18n.t('designs.export_pdf_btn'))}">
              <svg class="component-icon" aria-hidden="true"><use href="/icons.svg#picture_as_pdf"></use></svg>
            </button>
            <button type="button" class="component-button component-button--h34 component-button--icon-only is-hidden" data-ref="btn-designs-edit" data-tooltip="${escapeHtml(i18n.t('designs.edit_btn'))}" aria-label="${escapeHtml(i18n.t('designs.edit_btn'))}">
              <svg class="component-icon" aria-hidden="true"><use href="/icons.svg#edit"></use></svg>
            </button>
            <button type="button" class="component-button component-button--h34 component-button--danger" data-ref="btn-designs-delete">
              <svg class="component-icon" aria-hidden="true"><use href="/icons.svg#delete"></use></svg>
              <span data-ref="btn-designs-delete-label">${escapeHtml(i18n.t('designs.delete_btn'))}</span>
            </button>
          </div>
        </div>
      </div>

      <div class="component-block__scrollable" data-ref="designs-scrollable">
        <div class="component-promo-bar component-promo-bar--flush is-hidden" data-ref="designs-pro-banner">
          <span class="component-promo-bar__text">
            <svg class="component-icon" aria-hidden="true"><use href="/icons.svg#show_chart"></use></svg>
            <span>${escapeHtml(i18n.t('designs.pro_banner_text'))}</span>
          </span>
          <button type="button" class="component-button component-button--h34 component-button--black" data-ref="btn-designs-get-pro">
            ${escapeHtml(i18n.t('designs.pro_banner_cta'))}
          </button>
        </div>
        <div class="component-table-wrapper component-table-wrapper--flush" data-ref="designs-content">
          <div class="component-empty-state" data-ref="designs-loading">${escapeHtml(i18n.t('designs.loading'))}</div>
        </div>
      </div>
    </div>
  `;

  renderIcons(container);

  const toolbarEl = container.querySelector<HTMLElement>('[data-ref="designs-selection-toolbar"]');
  const selectionCountEl = container.querySelector<HTMLElement>('[data-ref="designs-selection-count"]');
  const exportPdfBtn = container.querySelector<HTMLButtonElement>('[data-ref="btn-designs-export-pdf"]');
  const editBtn = container.querySelector<HTMLButtonElement>('[data-ref="btn-designs-edit"]');
  const deleteBtn = container.querySelector<HTMLButtonElement>('[data-ref="btn-designs-delete"]');
  const deleteBtnLabel = container.querySelector<HTMLElement>('[data-ref="btn-designs-delete-label"]');

  const proBannerEl = container.querySelector<HTMLElement>('[data-ref="designs-pro-banner"]');
  const proBannerBtn = container.querySelector<HTMLButtonElement>('[data-ref="btn-designs-get-pro"]');
  const contentEl = container.querySelector<HTMLElement>('[data-ref="designs-content"]');

  proBannerBtn?.addEventListener('click', () => {
    if (navigate) {
      navigate('/pricing');
    } else {
      window.location.href = '/pricing';
    }
  });

  let designs: UserCanvasDesignItem[] = [];
  let isPro = false;
  const selectedUuids = new Set<string>();

  const syncSelectionToolbar = () => {
    const count = selectedUuids.size;
    if (!toolbarEl) return;

    if (count === 0) {
      toolbarEl.classList.add('is-hidden');
      editBtn?.classList.add('is-hidden');
      selectionCountEl?.classList.add('is-hidden');
      if (selectionCountEl) {
        selectionCountEl.textContent = '';
      }
      return;
    }

    toolbarEl.classList.remove('is-hidden');
    editBtn?.classList.toggle('is-hidden', count !== 1);

    if (selectionCountEl) {
      selectionCountEl.classList.remove('is-hidden');
      selectionCountEl.textContent = count === 1
        ? i18n.t('designs.selected_count_single')
        : i18n.t('designs.selected_count_plural', { count });
    }
    if (deleteBtnLabel) {
      deleteBtnLabel.textContent = count === 1
        ? i18n.t('designs.delete_btn')
        : i18n.t('designs.delete_btn_plural', { count });
    }
  };

  const renderStatCell = (val: number | null) => {
    if (isPro) {
      return String(val ?? 0);
    }
    return `<span class="component-badge component-badge--pill" data-ref="stat-pro-badge">${escapeHtml(i18n.t('designs.pro_locked_badge'))}</span>`;
  };

  const renderTable = () => {
    if (!contentEl) return;

    if (proBannerEl) {
      proBannerEl.classList.toggle('is-hidden', isPro || designs.length === 0);
    }

    if (designs.length === 0) {
      contentEl.innerHTML = `
        <div class="component-empty-state" data-ref="designs-empty-state">
          <strong>${escapeHtml(i18n.t('designs.empty_title'))}</strong>
          <span>${escapeHtml(i18n.t('designs.empty_desc'))}</span>
          <button type="button" class="component-button component-button--h34 component-button--black" data-ref="btn-designs-explore">
            ${escapeHtml(i18n.t('designs.empty_cta'))}
          </button>
        </div>
      `;
      const exploreBtn = contentEl.querySelector<HTMLButtonElement>('[data-ref="btn-designs-explore"]');
      exploreBtn?.addEventListener('click', () => {
        if (navigate) {
          navigate('/');
        } else {
          window.location.href = '/';
        }
      });
      syncSelectionToolbar();
      return;
    }

    const rowsHtml = designs
      .map((d) => {
        const isSelected = selectedUuids.has(d.uuid);
        const titleText = d.title ? escapeHtml(formatShortMessagePreview(d.title)) : escapeHtml(i18n.t('designs.no_title'));
        const hiddenBadgeHtml = d.is_hidden
          ? ` <span class="component-badge component-badge--warning component-badge--pill" data-ref="design-hidden-badge">${escapeHtml(i18n.t('designs.status_hidden'))}</span>`
          : '';
        const urlHtml = d.link_url
          ? `<a class="component-table__link" href="${escapeHtml(d.link_url)}" target="_blank" rel="noopener noreferrer" data-ref="design-row-link">${escapeHtml(formatShortUrl(d.link_url))}</a>`
          : escapeHtml(i18n.t('designs.no_url'));

        return `
          <tr data-ref="design-row" data-placement-uuid="${escapeHtml(d.uuid)}" data-selectable="true" class="${isSelected ? 'is-selected' : ''}">
            <td class="component-table__cell--pl20">
              <div class="component-table__design">
                <div class="component-thumb" data-ref="design-row-thumb">
                  <img
                    class="component-thumb__img"
                    src="/api/canvases/my-designs/${encodeURIComponent(d.uuid)}/preview"
                    alt="${escapeHtml(d.title || d.canvas_name)}"
                    loading="lazy"
                  />
                </div>
                <div class="component-table__design-info">
                  <a class="component-table__design-canvas" href="/c/${encodeURIComponent(d.canvas_uuid)}" data-ref="design-row-canvas-link">${escapeHtml(d.canvas_name)}</a>
                  <span class="component-table__design-meta">${escapeHtml(i18n.t('designs.pixels_meta', { height: d.height, pixels: d.pixel_count, width: d.width }))}</span>
                </div>
              </div>
            </td>
            <td>${titleText}${hiddenBadgeHtml}</td>
            <td class="component-table__cell--url">${urlHtml}</td>
            <td class="component-table__cell--num" data-ref="design-stat-hovers">${renderStatCell(d.hover_count)}</td>
            <td class="component-table__cell--num" data-ref="design-stat-clicks">${renderStatCell(d.click_count)}</td>
            <td class="component-table__cell--num component-table__cell--pr20" data-ref="design-stat-redirects">${renderStatCell(d.redirect_count)}</td>
          </tr>
        `;
      })
      .join('');

    contentEl.innerHTML = `
      <table class="component-table component-table--flush" data-ref="designs-table">
        <thead>
          <tr>
            <th class="component-table__cell--pl20">${escapeHtml(i18n.t('designs.col_design'))}</th>
            <th>${escapeHtml(i18n.t('designs.col_title'))}</th>
            <th>${escapeHtml(i18n.t('designs.col_url'))}</th>
            <th class="component-table__cell--num">${escapeHtml(i18n.t('designs.col_hovers'))}</th>
            <th class="component-table__cell--num">${escapeHtml(i18n.t('designs.col_clicks'))}</th>
            <th class="component-table__cell--num component-table__cell--pr20">${escapeHtml(i18n.t('designs.col_redirects'))}</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
        </tbody>
      </table>
    `;

    contentEl.querySelectorAll<HTMLTableRowElement>('[data-ref="design-row"]').forEach((rowEl) => {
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
      showToast(i18n.t('designs.export_pdf_pro_required'), 'info');
      if (navigate) {
        navigate('/pricing');
      } else {
        window.location.href = '/pricing';
      }
      return;
    }

    isExportingPdf = true;
    exportPdfBtn.disabled = true;

    try {
      const response = await fetch('/api/canvases/my-designs/report-pdf', {
        body: JSON.stringify({
          labels: {
            colClicks: i18n.t('designs.pdf_col_clicks'),
            colCtr: i18n.t('designs.pdf_col_ctr'),
            colDesign: i18n.t('designs.pdf_col_design'),
            colImpressions: i18n.t('designs.pdf_col_impressions'),
            colUrl: i18n.t('designs.pdf_col_url'),
            colVisits: i18n.t('designs.pdf_col_visits'),
            footerPage: i18n.t('designs.pdf_footer_page'),
            generatedAt: i18n.t('designs.pdf_generated_at'),
            summaryClicks: i18n.t('designs.pdf_summary_clicks'),
            summaryDesigns: i18n.t('designs.pdf_summary_designs'),
            summaryImpressions: i18n.t('designs.pdf_summary_impressions'),
            summaryVisits: i18n.t('designs.pdf_summary_visits'),
            title: i18n.t('designs.pdf_title'),
          },
          placementUuids: Array.from(selectedUuids),
        }),
        headers: {
          'Content-Type': 'application/json',
        },
        method: 'POST',
      });

      if (!response.ok) {
        let errorMessage = i18n.t('designs.export_pdf_error');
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
      anchor.download = 'boardstack-estadisticas-disenos.pdf';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      showToast(i18n.t('designs.export_pdf_success'), 'success');
    } catch {
      showToast(i18n.t('designs.export_pdf_error'), 'error');
    } finally {
      isExportingPdf = false;
      exportPdfBtn.disabled = false;
    }
  });

  editBtn?.addEventListener('click', () => {
    if (selectedUuids.size !== 1) return;
    const [targetUuid] = Array.from(selectedUuids);
    const selectedDesign = designs.find((d) => d.uuid === targetUuid);
    if (!selectedDesign) return;

    if (!isPro) {
      showToast(i18n.t('designs.edit_pro_required'), 'info');
      if (navigate) {
        navigate('/pricing');
      } else {
        window.location.href = '/pricing';
      }
      return;
    }

    const isSecretPlacement = selectedDesign.canvas_type === 'secret';

    const bodyHtml = isSecretPlacement
      ? `
      <div class="component-form" data-ref="edit-design-form">
        <label class="component-form__field">
          <span class="component-form__label">${escapeHtml(i18n.t('canvas.secret_message_label'))}</span>
          <textarea
            class="component-drawer__textarea"
            data-ref="input-edit-design-title"
            maxlength="2500"
            placeholder="${escapeHtml(i18n.t('canvas.secret_message_placeholder'))}"
          >${escapeHtml(selectedDesign.title || '')}</textarea>
        </label>
      </div>
    `
      : `
      <div class="component-form" data-ref="edit-design-form">
        <label class="component-form__field">
          <span class="component-form__label">${escapeHtml(i18n.t('canvas.title_label'))}</span>
          <input
            type="text"
            class="component-form__input"
            data-ref="input-edit-design-title"
            maxlength="120"
            value="${escapeHtml(selectedDesign.title || '')}"
            placeholder="${escapeHtml(i18n.t('canvas.title_placeholder'))}"
          />
        </label>
        <label class="component-form__field">
          <span class="component-form__label">${escapeHtml(i18n.t('canvas.link_label'))}</span>
          <input
            type="url"
            class="component-form__input"
            data-ref="input-edit-design-link"
            maxlength="512"
            value="${escapeHtml(selectedDesign.link_url || '')}"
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
      description: i18n.t('designs.edit_modal_desc'),
      onConfirm: async () => {
        const titleEl = modal.backdrop.querySelector<HTMLInputElement | HTMLTextAreaElement>('[data-ref="input-edit-design-title"]');
        const linkEl = modal.backdrop.querySelector<HTMLInputElement>('[data-ref="input-edit-design-link"]');
        const nextTitle = titleEl?.value.trim() || '';
        const nextLink = isSecretPlacement ? '' : (linkEl?.value.trim() || '');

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
            `/api/canvases/my-designs/${encodeURIComponent(selectedDesign.uuid)}`,
            {
              linkUrl: nextLink,
              title: nextTitle,
            }
          );

          if (!updateRes.ok || !updateRes.design) {
            let errorMsg = updateRes.error || i18n.t('designs.edit_error');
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

          selectedDesign.title = updateRes.design.title;
          selectedDesign.link_url = updateRes.design.link_url;
          renderTable();
          showToast(i18n.t('designs.edit_success'), 'success');
          return true;
        } catch (err: any) {
          modal.showError(err?.message || i18n.t('designs.edit_error'));
          modal.setConfirmLoading(false);
          return false;
        }
      },
      showCancel: true,
      showConfirm: true,
      size: 'sm',
      title: i18n.t('designs.edit_modal_title'),
    });
  });

  deleteBtn?.addEventListener('click', () => {
    const count = selectedUuids.size;
    if (count === 0) return;

    const targetUuids = Array.from(selectedUuids);
    const isSingle = count === 1;

    const modal = openModal({
      bodyHtml: `<div class="component-banner component-banner--danger" data-ref="delete-design-warning">${escapeHtml(i18n.t('designs.delete_modal_warning'))}</div>`,
      cancelText: i18n.t('common.cancel'),
      confirmClass: 'component-button--danger',
      confirmText: i18n.t('designs.delete_confirm_btn'),
      description: isSingle
        ? i18n.t('designs.delete_modal_desc_single')
        : i18n.t('designs.delete_modal_desc_plural', { count }),
      onConfirm: async () => {
        modal.clearError();
        modal.setConfirmLoading(true, i18n.t('common.saving'));

        try {
          const deleteRes = await deleteApi<DeleteUserCanvasDesignsResponse>('/api/canvases/my-designs', {
            placementUuids: targetUuids,
          });

          if (!deleteRes.ok) {
            modal.showError(deleteRes.error || i18n.t('designs.delete_error'));
            modal.setConfirmLoading(false);
            return false;
          }

          const deletedSet = new Set(deleteRes.deletedUuids || targetUuids);
          designs = designs.filter((d) => !deletedSet.has(d.uuid));
          deletedSet.forEach((id) => selectedUuids.delete(id));
          renderTable();

          showToast(
            deletedSet.size === 1
              ? i18n.t('designs.delete_success_single')
              : i18n.t('designs.delete_success_plural', { count: deletedSet.size }),
            'success'
          );
          return true;
        } catch (err: any) {
          modal.showError(err?.message || i18n.t('designs.delete_error'));
          modal.setConfirmLoading(false);
          return false;
        }
      },
      showCancel: true,
      showConfirm: true,
      size: 'sm',
      title: isSingle
        ? i18n.t('designs.delete_modal_title_single')
        : i18n.t('designs.delete_modal_title_plural', { count }),
    });
  });

  try {
    const res = await getApi<UserCanvasDesignsResponse>('/api/canvases/my-designs');
    if (!res.ok) {
      if (contentEl) {
        contentEl.innerHTML = `<div class="component-empty-state" data-ref="designs-error">${escapeHtml(i18n.t('designs.load_error'))}</div>`;
      }
      return container;
    }

    designs = res.designs || [];
    isPro = Boolean(res.isPro);
    renderTable();
  } catch {
    if (contentEl) {
      contentEl.innerHTML = `<div class="component-empty-state" data-ref="designs-error">${escapeHtml(i18n.t('designs.load_error'))}</div>`;
    }
  }

  return container;
}

export {
  createDesignsView
};
