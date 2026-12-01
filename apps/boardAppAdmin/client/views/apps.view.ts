import { adminContextService } from '../services/admin-context.service.js';
import { escapeHtml, removeEmptyState, renderEmptyState } from '../utils/dom.util.js';
import { getApi, patchApi } from '../services/api.service.js';
import { i18n } from '../i18n/i18n.service.js';
import { toast } from '../services/toast.service.js';

interface RegisteredAppItem {
  allowSelfRegistration: boolean;
  baseUrl: string;
  code: string;
  dbName: string;
  description: string | null;
  enrolledUsers: number;
  icon: string;
  id: number;
  isActive: boolean;
  isAdminApp: boolean;
  name: string;
  slug: string;
}

interface DynamicAppPageItem {
  appCode: string;
  appId: number | null;
  appName: string;
  icon: string;
  id: number;
  isEnabled: boolean;
  labelKey: string;
  moduleKey: string;
  requiredPermission: string;
  routePath: string;
  sortOrder: number;
}

async function createAppsView(): Promise<HTMLElement> {
  const container = document.createElement('div');
  container.className = 'component-container component-container--dashboard';
  container.setAttribute('data-ref', 'admin-apps-layout');

  const scope = adminContextService.getActiveScope();
  const canManageApps = Boolean(scope?.permissions.includes('admin:apps:manage'));

  container.innerHTML = `
    <div class="component-header component-header--row" data-ref="apps-header">
      <div class="component-header__text">
        <h1 class="component-title" data-ref="apps-title">${escapeHtml(i18n.t('admin.apps.title'))}</h1>
        <p class="component-subtitle" data-ref="apps-subtitle">${escapeHtml(i18n.t('admin.apps.subtitle'))}</p>
      </div>
    </div>

    <div class="component-grid--cards" data-ref="apps-cards-grid"></div>

    <div class="component-group" data-ref="apps-pages-group">
      <div class="component-item component-item--stacked">
        <h2 class="component-item__title">${escapeHtml(i18n.t('admin.apps.pages_title'))}</h2>
      </div>
    </div>

    <div class="component-table-wrapper" data-ref="apps-pages-table-wrapper">
      <table class="component-table" data-ref="apps-pages-table">
        <thead>
          <tr>
            <th>${escapeHtml(i18n.t('admin.apps.col_app'))}</th>
            <th>${escapeHtml(i18n.t('admin.apps.col_module'))}</th>
            <th>${escapeHtml(i18n.t('admin.apps.col_route'))}</th>
            <th>${escapeHtml(i18n.t('admin.apps.col_permission'))}</th>
            <th style="text-align:right">${escapeHtml(i18n.t('admin.apps.col_status'))}</th>
          </tr>
        </thead>
        <tbody data-ref="apps-pages-tbody"></tbody>
      </table>
    </div>
    <div data-ref="apps-empty-host"></div>
  `;

  const cardsGrid = container.querySelector<HTMLElement>('[data-ref="apps-cards-grid"]');
  const pagesTbody = container.querySelector<HTMLElement>('[data-ref="apps-pages-tbody"]');
  const emptyHost = container.querySelector<HTMLElement>('[data-ref="apps-empty-host"]');

  let pagesList: DynamicAppPageItem[] = [];

  const renderAppsData = (apps: RegisteredAppItem[], pages: DynamicAppPageItem[]) => {
    if (!cardsGrid || !pagesTbody || !emptyHost) return;

    if (apps.length === 0 && pages.length === 0) {
      cardsGrid.innerHTML = '';
      pagesTbody.innerHTML = '';
      renderEmptyState({
        container: emptyHost,
        dataRef: 'apps-empty-state',
        desc: i18n.t('admin.apps.empty_desc'),
        title: i18n.t('admin.apps.empty_title'),
      });
      return;
    }

    removeEmptyState(emptyHost, 'apps-empty-state');

    cardsGrid.innerHTML = apps.map((app) => `
      <div class="component-stat-card" data-ref="registered-app-${escapeHtml(app.code)}">
        <div class="component-stat-card__header">
          <div>
            <div class="component-item__title">${escapeHtml(app.name)}</div>
            <div class="component-table__subtext">${escapeHtml(app.code)}</div>
          </div>
          <div class="component-stat-card__icon">
            <svg class="component-icon" aria-hidden="true"><use href="/icons.svg#${escapeHtml(app.icon || 'apps')}"></use></svg>
          </div>
        </div>
        ${app.description ? `<div class="component-stat-card__meta">${escapeHtml(app.description)}</div>` : ''}
        <div class="component-chip-list">
          <span class="component-badge component-badge--pill ${app.isAdminApp ? 'component-badge--info' : 'component-badge--neutral'}">
            ${escapeHtml(app.isAdminApp ? i18n.t('admin.apps.mode_admin') : i18n.t('admin.apps.mode_public'))}
          </span>
          <span class="component-badge component-badge--pill ${app.allowSelfRegistration ? 'component-badge--success' : 'component-badge--warning'}">
            ${escapeHtml(app.allowSelfRegistration ? i18n.t('admin.apps.registration_open') : i18n.t('admin.apps.registration_closed'))}
          </span>
        </div>
        <div class="component-stat-card__meta">
          ${escapeHtml(i18n.t('admin.apps.enrolled_count', { count: app.enrolledUsers }))} · ${escapeHtml(app.dbName)}
        </div>
      </div>
    `).join('');

    pagesTbody.innerHTML = pages.map((p) => {
      const appDisplay = p.appId ? p.appName : i18n.t('admin.topbar.global_scope');
      const statusControl = canManageApps
        ? `<label class="component-switch" data-ref="switch-page-${p.id}">
             <input type="checkbox" data-action="toggle-page" data-page-id="${p.id}"${p.isEnabled ? ' checked' : ''} />
             <span class="component-switch__slider"></span>
           </label>`
        : `<span class="component-badge component-badge--pill ${p.isEnabled ? 'component-badge--success' : 'component-badge--neutral'}">
             ${escapeHtml(p.isEnabled ? i18n.t('admin.statuses.active') : i18n.t('admin.statuses.inactive'))}
           </span>`;

      return `
        <tr data-ref="app-page-row-${p.id}">
          <td><span class="component-table__primary">${escapeHtml(appDisplay)}</span></td>
          <td>
            <div style="display:flex;align-items:center;gap:8px;">
              <svg class="component-icon" style="width:16px;height:16px;" aria-hidden="true"><use href="/icons.svg#${escapeHtml(p.icon || 'apps')}"></use></svg>
              <span>${escapeHtml(i18n.t(p.labelKey))}</span>
            </div>
          </td>
          <td><span class="component-table__subtext">${escapeHtml(p.routePath)}</span></td>
          <td><span class="component-badge component-badge--pill component-badge--neutral">${escapeHtml(p.requiredPermission)}</span></td>
          <td style="text-align:right">${statusControl}</td>
        </tr>
      `;
    }).join('');
  };

  if (pagesTbody) {
    pagesTbody.addEventListener('change', async (e) => {
      const input = (e.target as HTMLElement | null)?.closest<HTMLInputElement>('[data-action="toggle-page"]');
      if (!input) return;

      const pageId = Number(input.getAttribute('data-page-id'));
      const pageItem = pagesList.find((p) => p.id === pageId);
      const nextEnabled = input.checked;
      input.disabled = true;

      try {
        const res = await patchApi<{ adminContext?: any; message?: string; ok?: boolean }>(
          `/api/admin/apps/pages/${pageId}`,
          { isEnabled: nextEnabled }
        );
        if (!res.ok) {
          input.checked = !nextEnabled;
          toast.error(res.message || i18n.t('common.error'));
          return;
        }
        if (pageItem) {
          pageItem.isEnabled = nextEnabled;
        }
        if (res.adminContext) {
          adminContextService.updateAdminContext(res.adminContext);
        }
        const appDisplay = pageItem?.appId ? pageItem.appName : i18n.t('admin.topbar.global_scope');
        toast.success(
          nextEnabled
            ? i18n.t('admin.apps.page_enabled', { app: appDisplay })
            : i18n.t('admin.apps.page_disabled', { app: appDisplay })
        );
      } catch {
        input.checked = !nextEnabled;
        toast.error(i18n.t('common.error'));
      } finally {
        input.disabled = false;
      }
    });
  }

  try {
    const res = await getApi<{ apps?: RegisteredAppItem[]; ok?: boolean; pages?: DynamicAppPageItem[] }>('/api/admin/apps');
    if (res.ok) {
      pagesList = Array.isArray(res.pages) ? res.pages : [];
      renderAppsData(Array.isArray(res.apps) ? res.apps : [], pagesList);
    }
  } catch {
    toast.error(i18n.t('common.error'));
  }

  return container;
}

export {
  createAppsView
};
