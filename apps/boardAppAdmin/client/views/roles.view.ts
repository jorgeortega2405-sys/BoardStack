import { adminContextService } from '../services/admin-context.service.js';
import { escapeHtml, hideElement, removeEmptyState, renderEmptyState, showElement } from '../utils/dom.util.js';
import { getApi } from '../services/api.service.js';
import { i18n } from '../i18n/i18n.service.js';
import { openModal } from '../components/modal.component.js';

interface RoleCatalogItem {
  canAccessAdmin: boolean;
  category: string;
  code: string;
  defaultScope: string;
  description: string | null;
  id: number;
  isDefault: boolean;
  name: string;
  permissions: string[];
  userCount: number;
}

interface PermissionCatalogItem {
  category: string;
  code: string;
  description: string | null;
  id: number;
  name: string;
  scope_type: string;
}

const CATEGORIES = ['all', 'platform', 'support', 'engineering', 'data', 'finance', 'operations', 'general'];

function formatRoleLabel(roleCode: string, fallbackName: string): string {
  const key = `roles.${roleCode}`;
  const translated = i18n.t(key);
  return translated && translated !== key ? translated : fallbackName;
}

async function createRolesView(): Promise<HTMLElement> {
  const container = document.createElement('div');
  container.className = 'component-container component-container--dashboard';
  container.setAttribute('data-ref', 'admin-roles-layout');

  const scope = adminContextService.getActiveScope();
  const scopeCode = scope?.code || 'global';

  container.innerHTML = `
    <div class="component-header component-header--row" data-ref="roles-header">
      <div class="component-header__text">
        <h1 class="component-title" data-ref="roles-title">${escapeHtml(i18n.t('admin.roles.title'))}</h1>
        <p class="component-subtitle" data-ref="roles-subtitle"></p>
      </div>
    </div>

    <div class="component-toolbar" data-ref="roles-toolbar">
      <div class="component-toolbar__filters">
        <div class="component-toggle-pill" data-ref="roles-category-tabs">
          ${CATEGORIES.map((cat, idx) => `
            <button type="button" class="component-tab${idx === 0 ? ' is-active' : ''}" data-ref="btn-role-cat-${escapeHtml(cat)}" data-role-category="${escapeHtml(cat)}">
              ${escapeHtml(i18n.t(`admin.categories.${cat}`))}
            </button>
          `).join('')}
        </div>
      </div>
    </div>

    <div class="component-table-wrapper" data-ref="roles-table-wrapper">
      <table class="component-table" data-ref="roles-table">
        <thead>
          <tr>
            <th>${escapeHtml(i18n.t('admin.roles.col_role'))}</th>
            <th>${escapeHtml(i18n.t('admin.roles.col_category'))}</th>
            <th>${escapeHtml(i18n.t('admin.roles.col_scope'))}</th>
            <th>${escapeHtml(i18n.t('admin.roles.col_access'))}</th>
            <th>${escapeHtml(i18n.t('admin.roles.col_users'))}</th>
            <th class="component-table__cell--right">${escapeHtml(i18n.t('admin.roles.col_permissions'))}</th>
          </tr>
        </thead>
        <tbody data-ref="roles-tbody"></tbody>
      </table>
    </div>
    <div data-ref="roles-empty-host"></div>
  `;

  const subtitleEl = container.querySelector<HTMLElement>('[data-ref="roles-subtitle"]');
  const catTabs = container.querySelectorAll<HTMLButtonElement>('[data-role-category]');
  const tableWrapper = container.querySelector<HTMLElement>('[data-ref="roles-table-wrapper"]');
  const tbody = container.querySelector<HTMLElement>('[data-ref="roles-tbody"]');
  const emptyHost = container.querySelector<HTMLElement>('[data-ref="roles-empty-host"]');

  let activeCategory = 'all';
  let allRoles: RoleCatalogItem[] = [];
  let permissionMap = new Map<string, PermissionCatalogItem>();

  const openRolePermissionsModal = (role: RoleCatalogItem) => {
    const roleLabel = formatRoleLabel(role.code, role.name);
    const itemsHtml = role.permissions.length > 0
      ? `<div class="component-group component-group--scroll-md">
          ${role.permissions.map((permCode) => {
            const detail = permissionMap.get(permCode);
            return `
              <div class="component-item">
                <div class="component-item__content">
                  <div class="component-item__text">
                    <div class="component-item__title">${escapeHtml(detail?.name || permCode)}</div>
                    <div class="component-item__desc">${escapeHtml(permCode)}${detail?.description ? ` — ${escapeHtml(detail.description)}` : ''}</div>
                  </div>
                </div>
              </div>
            `;
          }).join('')}
        </div>`
      : `<p class="component-subtitle">${escapeHtml(i18n.t('admin.roles.permissions_empty'))}</p>`;

    openModal({
      bodyHtml: itemsHtml,
      confirmText: i18n.t('common.close'),
      showCancel: false,
      showConfirm: true,
      size: 'md',
      title: i18n.t('admin.roles.modal_permissions_title', { role: roleLabel }),
    });
  };

  const renderRows = () => {
    if (!tbody || !tableWrapper || !emptyHost) return;

    const filtered = activeCategory === 'all'
      ? allRoles
      : allRoles.filter((r) => r.category === activeCategory);

    if (filtered.length === 0) {
      hideElement(tableWrapper);
      tbody.innerHTML = '';
      renderEmptyState({
        container: emptyHost,
        dataRef: 'roles-empty-state',
        desc: i18n.t('admin.roles.empty_desc'),
        graphicType: activeCategory !== 'all' ? 'search' : 'roles',
        isTable: true,
        title: i18n.t('admin.roles.empty_title'),
      });
      return;
    }

    removeEmptyState(emptyHost, 'roles-empty-state');
    showElement(tableWrapper);

    tbody.innerHTML = filtered.map((r) => {
      const scopeKey = r.defaultScope === 'global'
        ? 'admin.roles.scope_global'
        : (r.defaultScope === 'app' ? 'admin.roles.scope_app' : 'admin.roles.scope_both');
      const catKey = `admin.categories.${r.category}`;
      const catLabel = i18n.t(catKey);
      const accessLabel = r.canAccessAdmin
        ? i18n.t('admin.roles.access_admin_yes')
        : i18n.t('admin.roles.access_admin_no');
      const roleSub = `${r.code}${r.description ? ` · ${r.description}` : ''}`;

      return `
        <tr data-ref="role-row-${escapeHtml(r.code)}">
          <td class="component-table__cell--truncate">
            <div class="component-table__badge-stack">
              <span class="component-badge component-badge--sm">${escapeHtml(formatRoleLabel(r.code, r.name))}</span>
              <span class="component-badge component-badge--sm component-badge--truncate" title="${escapeHtml(roleSub)}">${escapeHtml(roleSub)}</span>
            </div>
          </td>
          <td><span class="component-badge component-badge--sm">${escapeHtml(catLabel && catLabel !== catKey ? catLabel : r.category)}</span></td>
          <td><span class="component-badge component-badge--sm">${escapeHtml(i18n.t(scopeKey))}</span></td>
          <td><span class="component-badge component-badge--sm">${escapeHtml(accessLabel)}</span></td>
          <td><span class="component-badge component-badge--sm">${escapeHtml(String(r.userCount))}</span></td>
          <td>
            <div class="component-table__actions">
              <span class="component-badge component-badge--sm">${escapeHtml(i18n.t('admin.roles.permissions_count', { count: r.permissions.length }))}</span>
              <button type="button" class="component-button component-button--h34" data-action="view-permissions" data-role-code="${escapeHtml(r.code)}">
                ${escapeHtml(i18n.t('admin.roles.view_permissions'))}
              </button>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  };

  catTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      const next = tab.getAttribute('data-role-category') || 'all';
      if (next === activeCategory) return;
      activeCategory = next;
      catTabs.forEach((t) => t.classList.toggle('is-active', t === tab));
      renderRows();
    });
  });

  if (tbody) {
    tbody.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-action="view-permissions"]');
      if (!btn) return;
      const code = btn.getAttribute('data-role-code') || '';
      const role = allRoles.find((r) => r.code === code);
      if (role) {
        openRolePermissionsModal(role);
      }
    });
  }

  try {
    const res = await getApi<{ ok?: boolean; permissions?: PermissionCatalogItem[]; roles?: RoleCatalogItem[] }>(
      `/api/admin/roles?app=${encodeURIComponent(scopeCode)}`
    );
    if (res.ok && Array.isArray(res.roles)) {
      allRoles = res.roles;
      permissionMap = new Map((res.permissions || []).map((p) => [p.code, p]));
      if (subtitleEl) {
        subtitleEl.textContent = i18n.t('admin.roles.subtitle', { count: allRoles.length });
      }
      renderRows();
    }
  } catch {}

  return container;
}

export {
  createRolesView
};
