import { adminContextService } from '../services/admin-context.service.js';
import { AVAILABLE_LANGUAGES, DEFAULT_LANGUAGE } from '../utils/languages.util.js';
import { escapeHtml, removeEmptyState, renderEmptyState } from '../utils/dom.util.js';
import { getApi, patchApi, postApi } from '../services/api.service.js';
import { i18n } from '../i18n/i18n.service.js';
import { openConfirmModal, openModal } from '../components/modal.component.js';
import { renderIcons } from '../services/icon.service.js';
import { toast } from '../services/toast.service.js';

interface CanvasTranslationDraft {
  description: string;
  name: string;
}

interface AdminCanvasItem {
  background_color: string;
  canvas_type?: 'logo' | 'place' | 'secret';
  closed_at: string | null;
  created_at: string;
  description: string | null;
  has_secret_image?: boolean;
  height: number;
  id: number;
  is_active: boolean;
  is_closed: boolean;
  is_public: boolean;
  name: string;
  placed_pixels: number;
  placement_count: number;
  price_per_pixel_cents: number;
  revenue_cents: number;
  translations?: Record<string, { description: string | null; name: string }>;
  updated_at: string;
  uuid: string;
  width: number;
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
              <input type="file" accept="image/png,image/jpeg,image/webp" class="is-hidden" data-ref="input-secret-image-file" />
              <button
                type="button"
                class="component-button component-button--h34 is-hidden"
                data-ref="btn-selected-secret-image"
                data-tooltip="${escapeHtml(i18n.t('admin.canvases.action_upload_secret'))}"
              >
                <svg class="component-icon" aria-hidden="true"><use href="/icons.svg#photo_library"></use></svg>
                <span data-ref="btn-selected-secret-label">${escapeHtml(i18n.t('admin.canvases.action_upload_secret'))}</span>
              </button>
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
                class="component-button component-button--h34"
                data-ref="btn-selected-close-canvas"
              >
                <span data-ref="btn-selected-close-label"></span>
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
                <th>${escapeHtml(i18n.t('admin.canvases.col_type'))}</th>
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
  const secretFileInput = container.querySelector<HTMLInputElement>('[data-ref="input-secret-image-file"]');
  const btnSecretImageSelected = container.querySelector<HTMLButtonElement>('[data-ref="btn-selected-secret-image"]');
  const btnSecretImageLabel = container.querySelector<HTMLElement>('[data-ref="btn-selected-secret-label"]');
  const btnEditSelected = container.querySelector<HTMLButtonElement>('[data-ref="btn-selected-edit-canvas"]');
  const btnCloseSelected = container.querySelector<HTMLButtonElement>('[data-ref="btn-selected-close-canvas"]');
  const btnCloseLabel = container.querySelector<HTMLElement>('[data-ref="btn-selected-close-label"]');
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

    if (btnCloseSelected && btnCloseLabel) {
      btnCloseLabel.textContent = selected.is_closed
        ? i18n.t('admin.canvases.action_reopen')
        : i18n.t('admin.canvases.action_close');
    }

    if (btnSecretImageSelected) {
      btnSecretImageSelected.classList.toggle('is-hidden', selected.canvas_type !== 'secret');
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
    const initialType: 'logo' | 'place' | 'secret' = existingCanvas?.canvas_type === 'secret'
      ? 'secret'
      : (existingCanvas?.canvas_type === 'place' ? 'place' : 'logo');
    const typeLocked = Boolean(isEdit && (existingCanvas?.placed_pixels || 0) > 0);
    const initialName = existingCanvas?.name || '';
    const initialDesc = existingCanvas?.description || '';
    const initialWidth = existingCanvas?.width ?? 100;
    const initialHeight = existingCanvas?.height ?? 100;
    const defaultPriceCents = initialType === 'place' ? 0 : (initialType === 'secret' ? 100 : 50);
    const initialPriceUsd = ((existingCanvas?.price_per_pixel_cents ?? defaultPriceCents) / 100).toFixed(2);
    const initialPublic = existingCanvas ? existingCanvas.is_public : true;
    const initialActive = existingCanvas ? existingCanvas.is_active : true;
    const initialClosed = existingCanvas ? existingCanvas.is_closed : false;

    const translationsDraft: Record<string, CanvasTranslationDraft> = {};
    if (existingCanvas?.translations) {
      for (const [langCode, entry] of Object.entries(existingCanvas.translations)) {
        const cleanLang = langCode.trim().toLowerCase();
        if (cleanLang) {
          translationsDraft[cleanLang] = {
            description: entry.description || '',
            name: entry.name || '',
          };
        }
      }
    }
    if (!translationsDraft[DEFAULT_LANGUAGE]) {
      translationsDraft[DEFAULT_LANGUAGE] = {
        description: initialDesc,
        name: initialName,
      };
    }

    let activeLang = DEFAULT_LANGUAGE;

    const renderLangOptionsHtml = () => AVAILABLE_LANGUAGES
      .map((lang) => {
        const hasValue = Boolean(translationsDraft[lang.code]?.name.trim());
        const suffix = lang.code === DEFAULT_LANGUAGE
          ? ` (${i18n.t('admin.canvases.lang_default_tag')})`
          : (hasValue ? ' ✓' : '');
        const selectedAttr = lang.code === activeLang ? 'selected' : '';
        return `<option value="${escapeHtml(lang.code)}" ${selectedAttr}>${escapeHtml(lang.name)}${escapeHtml(suffix)}</option>`;
      })
      .join('');

    const bodyHtml = `
      <div class="component-form-stack" data-ref="canvas-form-stack">
        <div class="component-form-group">
          <span class="component-form-label">${escapeHtml(i18n.t('admin.canvases.field_language'))}</span>
          <div class="component-lang-toolbar" data-ref="canvas-lang-toolbar">
            <select class="component-input" data-ref="select-canvas-lang">
              ${renderLangOptionsHtml()}
            </select>
            <button type="button" class="component-button component-button--h34" data-ref="btn-auto-translate">
              <svg class="component-icon" aria-hidden="true"><use href="/icons.svg#auto_awesome"></use></svg>
              <span data-ref="btn-auto-translate-label">${escapeHtml(i18n.t('admin.canvases.action_auto_translate'))}</span>
            </button>
          </div>
          <div class="component-lang-pills" data-ref="canvas-lang-pills"></div>
          <p class="component-form-hint">${escapeHtml(i18n.t('admin.canvases.field_translations_hint'))}</p>
        </div>

        <label class="component-form-group">
          <span class="component-form-label">${escapeHtml(i18n.t('admin.canvases.field_name'))}</span>
          <input
            type="text"
            class="component-input"
            data-ref="input-canvas-name"
            maxlength="120"
            value="${escapeHtml(translationsDraft[activeLang]?.name || '')}"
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
          >${escapeHtml(translationsDraft[activeLang]?.description || '')}</textarea>
        </label>

        <label class="component-form-group">
          <span class="component-form-label">${escapeHtml(i18n.t('admin.canvases.field_type'))}</span>
          <select class="component-input" data-ref="select-canvas-type" ${typeLocked ? 'disabled' : ''}>
            <option value="logo" ${initialType === 'logo' ? 'selected' : ''}>${escapeHtml(i18n.t('admin.canvases.type_logo'))}</option>
            <option value="place" ${initialType === 'place' ? 'selected' : ''}>${escapeHtml(i18n.t('admin.canvases.type_place'))}</option>
            <option value="secret" ${initialType === 'secret' ? 'selected' : ''}>${escapeHtml(i18n.t('admin.canvases.type_secret'))}</option>
          </select>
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
        <p class="component-form-hint" data-ref="canvas-dimensions-hint">${escapeHtml(i18n.t('admin.canvases.field_dimensions_hint'))}</p>

        <label class="component-form-group">
          <span class="component-form-label">${escapeHtml(i18n.t('admin.canvases.field_price_usd'))}</span>
          <input type="number" class="component-input" data-ref="input-canvas-price" min="0" max="1000" step="0.01" value="${escapeHtml(initialPriceUsd)}" ${initialType === 'place' ? 'disabled' : ''} />
        </label>

        <label class="component-checkbox-row">
          <input type="checkbox" class="component-checkbox" data-ref="input-canvas-public" ${initialPublic ? 'checked' : ''} />
          <span>${escapeHtml(i18n.t('admin.canvases.field_public'))}</span>
        </label>

        <label class="component-checkbox-row">
          <input type="checkbox" class="component-checkbox" data-ref="input-canvas-active" ${initialActive ? 'checked' : ''} />
          <span>${escapeHtml(i18n.t('admin.canvases.field_active'))}</span>
        </label>

        <label class="component-checkbox-row">
          <input type="checkbox" class="component-checkbox" data-ref="input-canvas-closed" ${initialClosed ? 'checked' : ''} />
          <span>${escapeHtml(i18n.t('admin.canvases.field_closed'))}</span>
        </label>
      </div>
    `;

    const modal = openModal({
      bodyHtml,
      cancelText: i18n.t('common.cancel'),
      confirmText: isEdit ? i18n.t('admin.canvases.modal_edit_btn') : i18n.t('admin.canvases.modal_create_btn'),
      onConfirm: async (inst) => {
        inst.clearError();
        const activeNameInput = inst.body.querySelector<HTMLInputElement>('[data-ref="input-canvas-name"]');
        const activeDescInput = inst.body.querySelector<HTMLTextAreaElement>('[data-ref="input-canvas-description"]');
        translationsDraft[activeLang] = {
          description: activeDescInput?.value.trim() || '',
          name: activeNameInput?.value.trim() || '',
        };

        const baseEntry = translationsDraft[DEFAULT_LANGUAGE];
        const nameVal = (baseEntry?.name || '').trim();
        const descVal = (baseEntry?.description || '').trim();
        const widthVal = Number(inst.body.querySelector<HTMLInputElement>('[data-ref="input-canvas-width"]')?.value);
        const heightVal = Number(inst.body.querySelector<HTMLInputElement>('[data-ref="input-canvas-height"]')?.value);
        const priceUsdVal = Number(inst.body.querySelector<HTMLInputElement>('[data-ref="input-canvas-price"]')?.value);
        const selectedTypeVal = inst.body.querySelector<HTMLSelectElement>('[data-ref="select-canvas-type"]')?.value;
        const canvasTypeVal = selectedTypeVal === 'secret'
          ? 'secret'
          : (selectedTypeVal === 'place' ? 'place' : 'logo');
        const isPublicVal = Boolean(inst.body.querySelector<HTMLInputElement>('[data-ref="input-canvas-public"]')?.checked);
        const isActiveVal = Boolean(inst.body.querySelector<HTMLInputElement>('[data-ref="input-canvas-active"]')?.checked);
        const isClosedVal = Boolean(inst.body.querySelector<HTMLInputElement>('[data-ref="input-canvas-closed"]')?.checked);

        if (nameVal.length < 2 || nameVal.length > 120) {
          switchLanguage(DEFAULT_LANGUAGE);
          inst.showError(i18n.t('admin.canvases.error_invalid_name'));
          return false;
        }
        if (!Number.isInteger(widthVal) || !Number.isInteger(heightVal) || widthVal < 10 || heightVal < 10 || widthVal > 2000 || heightVal > 2000) {
          inst.showError(i18n.t('admin.canvases.error_invalid_dimensions'));
          return false;
        }
        const priceCents = canvasTypeVal === 'place' ? 0 : Math.round(priceUsdVal * 100);
        if (canvasTypeVal !== 'place' && (!Number.isFinite(priceUsdVal) || priceCents < 1 || priceCents > 100000)) {
          inst.showError(i18n.t('admin.canvases.error_invalid_price'));
          return false;
        }

        const cleanedTranslations: Record<string, { description: string | null; name: string }> = {};
        for (const [langCode, entry] of Object.entries(translationsDraft)) {
          const cleanName = entry.name.trim();
          const cleanDesc = entry.description.trim();
          if (cleanName.length >= 2 && cleanName.length <= 120) {
            cleanedTranslations[langCode] = {
              description: cleanDesc || null,
              name: cleanName,
            };
          }
        }

        const payload = {
          canvasType: canvasTypeVal,
          description: descVal,
          height: heightVal,
          isActive: isActiveVal,
          isClosed: isClosedVal,
          isPublic: isPublicVal,
          name: nameVal,
          pricePerPixelCents: priceCents,
          translations: cleanedTranslations,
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

    const langSelectEl = modal.body.querySelector<HTMLSelectElement>('[data-ref="select-canvas-lang"]');
    const langPillsEl = modal.body.querySelector<HTMLElement>('[data-ref="canvas-lang-pills"]');
    const autoTranslateBtn = modal.body.querySelector<HTMLButtonElement>('[data-ref="btn-auto-translate"]');
    const autoTranslateLabelEl = modal.body.querySelector<HTMLElement>('[data-ref="btn-auto-translate-label"]');
    const nameInputEl = modal.body.querySelector<HTMLInputElement>('[data-ref="input-canvas-name"]');
    const descInputEl = modal.body.querySelector<HTMLTextAreaElement>('[data-ref="input-canvas-description"]');
    const typeSelectEl = modal.body.querySelector<HTMLSelectElement>('[data-ref="select-canvas-type"]');
    const priceInputEl = modal.body.querySelector<HTMLInputElement>('[data-ref="input-canvas-price"]');

    if (typeSelectEl && priceInputEl) {
      typeSelectEl.addEventListener('change', () => {
        if (typeSelectEl.value === 'place') {
          priceInputEl.value = '0.00';
          priceInputEl.disabled = true;
        } else {
          priceInputEl.disabled = false;
          if (typeSelectEl.value === 'secret') {
            priceInputEl.value = '1.00';
          } else if (priceInputEl.value === '1.00' || priceInputEl.value === '0.00') {
            priceInputEl.value = '0.50';
          }
        }
      });
    }

    const renderLangPills = () => {
      if (!langPillsEl) return;
      const codes = new Set<string>([DEFAULT_LANGUAGE, activeLang]);
      for (const [code, entry] of Object.entries(translationsDraft)) {
        if (entry.name.trim() || entry.description.trim()) {
          codes.add(code);
        }
      }
      langPillsEl.innerHTML = Array.from(codes)
        .map((code) => {
          const isActive = code === activeLang;
          return `<button type="button" class="component-lang-pill${isActive ? ' is-active' : ''}" data-ref="btn-lang-pill-${escapeHtml(code)}" data-lang-code="${escapeHtml(code)}">${escapeHtml(code)}</button>`;
        })
        .join('');

      langPillsEl.querySelectorAll<HTMLButtonElement>('[data-lang-code]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const nextLang = btn.getAttribute('data-lang-code');
          if (nextLang) {
            switchLanguage(nextLang);
          }
        });
      });

      if (langSelectEl) {
        langSelectEl.innerHTML = renderLangOptionsHtml();
        langSelectEl.value = activeLang;
      }
    };

    const syncCurrentLangDraft = () => {
      translationsDraft[activeLang] = {
        description: descInputEl?.value || '',
        name: nameInputEl?.value || '',
      };
      renderLangPills();
    };

    const switchLanguage = (nextLang: string) => {
      const cleanNext = nextLang.trim().toLowerCase();
      if (!cleanNext) return;
      translationsDraft[activeLang] = {
        description: descInputEl?.value || '',
        name: nameInputEl?.value || '',
      };
      activeLang = cleanNext;
      const targetDraft = translationsDraft[activeLang] || { description: '', name: '' };
      if (nameInputEl) {
        nameInputEl.value = targetDraft.name;
        nameInputEl.placeholder = activeLang === DEFAULT_LANGUAGE
          ? i18n.t('admin.canvases.field_name_placeholder')
          : i18n.t('admin.canvases.field_name_optional_placeholder');
      }
      if (descInputEl) {
        descInputEl.value = targetDraft.description;
      }
      renderLangPills();
    };

    nameInputEl?.addEventListener('input', syncCurrentLangDraft);
    descInputEl?.addEventListener('input', syncCurrentLangDraft);
    langSelectEl?.addEventListener('change', () => {
      if (langSelectEl.value) {
        switchLanguage(langSelectEl.value);
      }
    });

    autoTranslateBtn?.addEventListener('click', async () => {
      modal.clearError();
      translationsDraft[activeLang] = {
        description: descInputEl?.value || '',
        name: nameInputEl?.value || '',
      };

      const baseEntry = translationsDraft[DEFAULT_LANGUAGE];
      const baseName = (baseEntry?.name || '').trim();
      const baseDesc = (baseEntry?.description || '').trim();
      if (baseName.length < 2 || baseName.length > 120) {
        switchLanguage(DEFAULT_LANGUAGE);
        modal.showError(i18n.t('admin.canvases.error_invalid_name'));
        return;
      }

      const allTargetLangs = AVAILABLE_LANGUAGES.map((l) => l.code);

      autoTranslateBtn.disabled = true;
      if (autoTranslateLabelEl) {
        autoTranslateLabelEl.textContent = i18n.t('admin.canvases.action_translating');
      }

      try {
        const res = await postApi<{
          message?: string;
          ok?: boolean;
          translations?: Record<string, { description: string | null; name: string }>;
        }>(`/api/admin/canvases/translate?app=${encodeURIComponent(scopeCode)}`, {
          description: baseDesc,
          name: baseName,
          sourceLang: DEFAULT_LANGUAGE,
          targetLangs: allTargetLangs,
        });

        if (!res.ok || !res.translations) {
          modal.showError(res.message || i18n.t('admin.canvases.translate_error'));
          return;
        }

        let appliedCount = 0;
        for (const [langCode, entry] of Object.entries(res.translations)) {
          const cleanCode = langCode.trim().toLowerCase();
          const cleanName = typeof entry?.name === 'string' ? entry.name.trim() : '';
          if (!cleanName) {
            continue;
          }
          translationsDraft[cleanCode] = {
            description: typeof entry?.description === 'string' ? entry.description.trim() : '',
            name: cleanName,
          };
          appliedCount += 1;
        }

        if (translationsDraft[activeLang]) {
          if (nameInputEl) nameInputEl.value = translationsDraft[activeLang].name;
          if (descInputEl) descInputEl.value = translationsDraft[activeLang].description;
        }

        renderLangPills();
        if (appliedCount > 0) {
          toast.success(i18n.t('admin.canvases.translate_success', { count: appliedCount }));
        } else {
          modal.showError(i18n.t('admin.canvases.translate_error'));
        }
      } catch {
        modal.showError(i18n.t('admin.canvases.translate_error'));
      } finally {
        autoTranslateBtn.disabled = false;
        if (autoTranslateLabelEl) {
          autoTranslateLabelEl.textContent = i18n.t('admin.canvases.action_auto_translate');
        }
      }
    });

    renderLangPills();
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
      let statusBadgeClass = 'component-badge--success';
      let statusLabel = i18n.t('admin.canvases.status_active');
      if (!canvas.is_active) {
        statusBadgeClass = 'component-badge--danger';
        statusLabel = i18n.t('admin.canvases.status_inactive');
      } else if (canvas.is_closed) {
        statusBadgeClass = 'component-badge--neutral';
        statusLabel = i18n.t('admin.canvases.status_closed');
      }
      const visibilityBadgeClass = canvas.is_public ? 'component-badge--info' : 'component-badge--neutral';
      const visibilityLabel = canvas.is_public ? i18n.t('admin.canvases.visibility_public') : i18n.t('admin.canvases.visibility_hidden');
      const isSecret = canvas.canvas_type === 'secret';
      const isPlace = canvas.canvas_type === 'place';
      const typeBadgeClass = isSecret
        ? 'component-badge--info'
        : (isPlace ? 'component-badge--success' : 'component-badge--neutral');
      const typeLabel = isSecret
        ? i18n.t('admin.canvases.type_secret')
        : (isPlace ? i18n.t('admin.canvases.type_place') : i18n.t('admin.canvases.type_logo'));
      const priceBadgeText = isPlace
        ? i18n.t('admin.canvases.price_free')
        : `${formatUsdCents(canvas.price_per_pixel_cents)} USD`;
      const secretImgStatusHtml = isSecret
        ? `<div class="component-table__subtext">${escapeHtml(canvas.has_secret_image ? i18n.t('admin.canvases.secret_image_ready') : i18n.t('admin.canvases.secret_image_missing'))}</div>`
        : '';
      const isSelected = selectedUuid === canvas.uuid;

      return `
        <tr data-ref="canvas-row-${escapeHtml(canvas.uuid)}" data-canvas-uuid="${escapeHtml(canvas.uuid)}" data-selectable="true" class="${isSelected ? 'is-selected' : ''}">
          <td class="component-table__cell--pl20">
            <div class="component-table__primary">${escapeHtml(canvas.name)}</div>
            <div class="component-table__subtext">${escapeHtml(canvas.description || canvas.uuid)}</div>
          </td>
          <td>
            <span class="component-badge component-badge--pill ${typeBadgeClass}">${escapeHtml(typeLabel)}</span>
            ${secretImgStatusHtml}
          </td>
          <td>
            <div class="component-table__primary">${escapeHtml(`${canvas.width} × ${canvas.height} px`)}</div>
            <div class="component-table__subtext">${escapeHtml(i18n.t('admin.canvases.occupancy_meta', { logos: canvas.placement_count, placed: canvas.placed_pixels }))}</div>
          </td>
          <td>
            <span class="component-badge component-badge--neutral component-badge--pill">${escapeHtml(priceBadgeText)}</span>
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

  btnSecretImageSelected?.addEventListener('click', () => {
    const selected = getSelectedCanvas();
    if (!selected || selected.canvas_type !== 'secret') return;
    secretFileInput?.click();
  });

  secretFileInput?.addEventListener('change', async () => {
    const selected = getSelectedCanvas();
    const file = secretFileInput.files?.[0];
    secretFileInput.value = '';
    if (!selected || !file) return;

    if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) {
      toast.error(i18n.t('admin.canvases.error_invalid_secret_file'));
      return;
    }

    if (btnSecretImageSelected) btnSecretImageSelected.disabled = true;
    if (btnSecretImageLabel) btnSecretImageLabel.textContent = i18n.t('admin.canvases.secret_upload_processing');

    try {
      const objectUrl = URL.createObjectURL(file);
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => {
          URL.revokeObjectURL(objectUrl);
          resolve(el);
        };
        el.onerror = () => {
          URL.revokeObjectURL(objectUrl);
          reject(new Error('Image load error'));
        };
        el.src = objectUrl;
      });

      const targetW = Math.max(10, Number(selected.width) || 100);
      const targetH = Math.max(10, Number(selected.height) || 100);
      const offscreen = document.createElement('canvas');
      offscreen.width = targetW;
      offscreen.height = targetH;
      const offCtx = offscreen.getContext('2d');
      if (!offCtx) {
        throw new Error('Canvas 2D context unavailable');
      }

      offCtx.fillStyle = '#FFFFFF';
      offCtx.fillRect(0, 0, targetW, targetH);
      const scale = Math.max(targetW / Math.max(1, img.naturalWidth), targetH / Math.max(1, img.naturalHeight));
      const drawW = img.naturalWidth * scale;
      const drawH = img.naturalHeight * scale;
      const drawX = (targetW - drawW) / 2;
      const drawY = (targetH - drawH) / 2;
      offCtx.imageSmoothingEnabled = true;
      offCtx.imageSmoothingQuality = 'high';
      offCtx.drawImage(img, drawX, drawY, drawW, drawH);

      const pngBlob = await new Promise<Blob>((resolve, reject) => {
        offscreen.toBlob((blob) => {
          if (blob) resolve(blob);
          else reject(new Error('Failed to encode PNG'));
        }, 'image/png');
      });

      const uploadRes = await fetch(
        `/api/admin/canvases/${encodeURIComponent(selected.uuid)}/secret-image?app=${encodeURIComponent(scopeCode)}`,
        {
          body: pngBlob,
          headers: { 'Content-Type': 'image/png' },
          method: 'POST',
        }
      );
      const data = await uploadRes.json().catch(() => ({ ok: false }));
      if (!uploadRes.ok || !data?.ok) {
        toast.error(data?.error || data?.message || i18n.t('admin.canvases.error_secret_upload'));
        return;
      }

      toast.success(i18n.t('admin.canvases.secret_upload_success', { height: targetH, width: targetW }));
      await loadCanvases();
    } catch {
      toast.error(i18n.t('admin.canvases.error_secret_upload'));
    } finally {
      if (btnSecretImageSelected) btnSecretImageSelected.disabled = false;
      if (btnSecretImageLabel) btnSecretImageLabel.textContent = i18n.t('admin.canvases.action_upload_secret');
    }
  });

  btnEditSelected?.addEventListener('click', () => {
    const selected = getSelectedCanvas();
    if (!selected) return;
    openCanvasFormModal(selected);
  });

  btnCloseSelected?.addEventListener('click', () => {
    const selected = getSelectedCanvas();
    if (!selected) return;
    const nextClosed = !selected.is_closed;

    openConfirmModal({
      confirmText: nextClosed ? i18n.t('admin.canvases.action_close') : i18n.t('admin.canvases.action_reopen'),
      description: nextClosed
        ? i18n.t('admin.canvases.confirm_close_desc', { name: selected.name })
        : i18n.t('admin.canvases.confirm_reopen_desc', { name: selected.name }),
      isDanger: false,
      onConfirm: async () => {
        const res = await patchApi<{ message?: string; ok?: boolean }>(
          `/api/admin/canvases/${encodeURIComponent(selected.uuid)}/closed?app=${encodeURIComponent(scopeCode)}`,
          { isClosed: nextClosed }
        );
        if (!res.ok) {
          toast.error(res.message || i18n.t('common.error'));
          return false;
        }
        toast.success(nextClosed ? i18n.t('admin.canvases.closed_success') : i18n.t('admin.canvases.reopened_success'));
        await loadCanvases();
        return true;
      },
      title: nextClosed ? i18n.t('admin.canvases.confirm_close_title') : i18n.t('admin.canvases.confirm_reopen_title'),
    });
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
