import { adminContextService } from '../services/admin-context.service.js';
import { currentUser, deleteApi, getApi, patchApi, postApi } from '../services/api.service.js';
import { escapeHtml, hideElement, registerViewCleanup, removeEmptyState, renderEmptyState, setupInfiniteScroll, showElement } from '../utils/dom.util.js';
import { getUserAvatarUrl } from '../utils/avatar.util.js';
import { i18n } from '../i18n/i18n.service.js';
import { openConfirmModal, openModal } from '../components/modal.component.js';
import { toast } from '../services/toast.service.js';

interface AdminUserAppItem {
  appCode: string;
  appName: string;
  enrolledVia: string;
  status: string;
}

interface AdminUserRoleItem {
  appCode: string;
  appId: number | null;
  appName: string;
  canAccessAdmin: boolean;
  category: string;
  isGlobal: boolean;
  roleCode: string;
  roleName: string;
}

interface AdminUserRow {
  appStatus: string | null;
  apps: AdminUserAppItem[];
  avatarUrl: string | null;
  createdAt: string;
  email: string;
  enrolledVia: string | null;
  id: number;
  lastLoginAt: string | null;
  roles: AdminUserRoleItem[];
  status: string;
  twoFactorEnabled: boolean;
  username: string;
}

interface CatalogRoleOption {
  category: string;
  code: string;
  defaultScope: string;
  name: string;
}

interface CatalogAppOption {
  code: string;
  isActive: boolean;
  isAdminApp: boolean;
  name: string;
}

function formatRoleLabel(roleCode: string, fallbackName: string): string {
  const key = `roles.${roleCode}`;
  const translated = i18n.t(key);
  return translated && translated !== key ? translated : fallbackName;
}

function formatStatusLabel(status: string): string {
  const key = `admin.statuses.${status}`;
  const translated = i18n.t(key);
  return translated && translated !== key ? translated : status;
}

async function createUsersView(): Promise<HTMLElement> {
  const container = document.createElement('div');
  container.className = 'component-container component-container--dashboard';
  container.setAttribute('data-ref', 'admin-users-layout');

  const scope = adminContextService.getActiveScope();
  const summary = adminContextService.getSummary();
  const scopeCode = scope?.code || 'global';
  const scopeName = scope?.isGlobal ? i18n.t('admin.topbar.global_scope') : (scope?.name || '');
  const canManageUsers = Boolean(scope?.permissions.includes('admin:users:manage'));
  const canAssignRoles = Boolean(scope?.permissions.includes('admin:roles:assign'));
  const isSuperAdmin = Boolean(summary?.globalRoles.includes('SUPER_ADMIN'));

  const title = scope?.isGlobal
    ? i18n.t('admin.users.title_global')
    : i18n.t('admin.users.title_app', { app: scopeName });
  const subtitle = scope?.isGlobal
    ? i18n.t('admin.users.subtitle_global')
    : i18n.t('admin.users.subtitle_app', { app: scopeName });

  const statusFilters = scope?.isGlobal
    ? ['all', 'active', 'suspended', 'disabled']
    : ['all', 'active', 'suspended', 'revoked'];

  container.innerHTML = `
    <div class="component-header component-header--row" data-ref="users-header">
      <div class="component-header__text">
        <h1 class="component-title" data-ref="users-title">${escapeHtml(title)}</h1>
        <p class="component-subtitle" data-ref="users-subtitle">${escapeHtml(subtitle)}</p>
      </div>
    </div>

    <div class="component-toolbar" data-ref="users-toolbar">
      <div class="component-toolbar__search">
        <div class="component-search" data-ref="users-search-box">
          <div class="component-search__icon">
            <svg class="component-icon" aria-hidden="true"><use href="/icons.svg#search"></use></svg>
          </div>
          <div class="component-search__input-box">
            <input type="text" class="component-search__input" data-ref="users-search-input" placeholder="${escapeHtml(i18n.t('admin.users.search_placeholder'))}" maxlength="80" autocomplete="off" />
          </div>
        </div>
      </div>

      <div class="component-toolbar__filters">
        <div class="component-toggle-pill" data-ref="users-status-tabs">
          ${statusFilters.map((st, idx) => `
            <button type="button" class="component-tab${idx === 0 ? ' is-active' : ''}" data-ref="btn-status-filter-${escapeHtml(st)}" data-status-filter="${escapeHtml(st)}">
              ${escapeHtml(formatStatusLabel(st))}
            </button>
          `).join('')}
        </div>
      </div>
    </div>

    <div class="component-table-wrapper" data-ref="users-table-wrapper">
      <table class="component-table" data-ref="users-table">
        <thead>
          <tr>
            <th>${escapeHtml(i18n.t('admin.users.col_user'))}</th>
            <th>${escapeHtml(i18n.t('admin.users.col_apps'))}</th>
            <th>${escapeHtml(i18n.t('admin.users.col_roles'))}</th>
            <th>${escapeHtml(i18n.t('admin.users.col_status'))}</th>
            ${(canManageUsers || canAssignRoles) ? `<th class="component-table__cell--right">${escapeHtml(i18n.t('admin.users.col_actions'))}</th>` : ''}
          </tr>
        </thead>
        <tbody data-ref="users-tbody"></tbody>
      </table>
    </div>
    <div data-ref="users-empty-host"></div>
    <div class="component-infinite-sentinel is-hidden" data-ref="users-sentinel"></div>
  `;

  const USERS_PAGE_SIZE = 25;
  const searchInput = container.querySelector<HTMLInputElement>('[data-ref="users-search-input"]');
  const statusTabs = container.querySelectorAll<HTMLButtonElement>('[data-status-filter]');
  const tableWrapper = container.querySelector<HTMLElement>('[data-ref="users-table-wrapper"]');
  const tbody = container.querySelector<HTMLElement>('[data-ref="users-tbody"]');
  const emptyHost = container.querySelector<HTMLElement>('[data-ref="users-empty-host"]');
  const sentinelEl = container.querySelector<HTMLElement>('[data-ref="users-sentinel"]');
  const scrollRoot = document.querySelector<HTMLElement>('[data-ref="scrollable-body"]');

  let activeStatus = 'all';
  let searchQuery = '';
  let usersCache: AdminUserRow[] = [];
  let rolesCatalogCache: CatalogRoleOption[] | null = null;
  let appsCatalogCache: CatalogAppOption[] | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let hasMore = false;
  let requestSeq = 0;

  const ensureCatalogs = async (): Promise<{ apps: CatalogAppOption[]; roles: CatalogRoleOption[] }> => {
    if (!rolesCatalogCache) {
      const rolesRes = await getApi<{ ok?: boolean; roles?: CatalogRoleOption[] }>(`/api/admin/roles?app=${encodeURIComponent(scopeCode)}`);
      rolesCatalogCache = rolesRes.ok && Array.isArray(rolesRes.roles) ? rolesRes.roles : [];
    }
    if (!appsCatalogCache && canManageUsers && scope?.isGlobal) {
      const appsRes = await getApi<{ apps?: CatalogAppOption[]; ok?: boolean }>('/api/admin/apps');
      appsCatalogCache = appsRes.ok && Array.isArray(appsRes.apps) ? appsRes.apps : [];
    }
    return { apps: appsCatalogCache || [], roles: rolesCatalogCache };
  };

  const buildUserRowsHtml = (batch: AdminUserRow[]) => batch.map((u) => {
    const avatarSrc = getUserAvatarUrl({ avatar_url: u.avatarUrl, id: u.id, username: u.username }, 32);
    const effectiveStatus = scope?.isGlobal ? u.status : (u.appStatus || u.status);

    const appsHtml = u.apps.length > 0
      ? `<div class="component-table__badge-group">${u.apps.map((app) => `
          <span class="component-badge component-badge--sm">
            ${escapeHtml(app.appName)}
          </span>
        `).join('')}</div>`
      : `<span class="component-badge component-badge--sm">${escapeHtml(i18n.t('admin.users.no_apps'))}</span>`;

    const rolesHtml = u.roles.length > 0
      ? `<div class="component-table__badge-group">${u.roles.map((r) => {
          const roleLabel = formatRoleLabel(r.roleCode, r.roleName);
          const scopeTag = r.isGlobal ? i18n.t('admin.roles.scope_global') : r.appName;
          const revokeBtn = canAssignRoles
            ? `<button type="button" class="component-chip__btn" data-action="revoke-role" data-user-id="${u.id}" data-role-code="${escapeHtml(r.roleCode)}" data-role-scope="${escapeHtml(r.appCode)}" data-tooltip="${escapeHtml(i18n.t('admin.users.confirm_revoke_title'))}" aria-label="${escapeHtml(i18n.t('admin.users.confirm_revoke_title'))}">
                 <svg class="component-icon" aria-hidden="true"><use href="/icons.svg#close"></use></svg>
               </button>`
            : '';
          return `
            <span class="component-badge component-badge--sm">
              <span>${escapeHtml(roleLabel)} (${escapeHtml(scopeTag)})</span>
              ${revokeBtn}
            </span>
          `;
        }).join('')}</div>`
      : `<span class="component-badge component-badge--sm">${escapeHtml(i18n.t('admin.users.no_roles'))}</span>`;

    const actionButtons: string[] = [];
    if (canAssignRoles) {
      actionButtons.push(`
        <button type="button" class="component-button component-button--h34" data-action="assign-role" data-user-id="${u.id}">
          ${escapeHtml(i18n.t('admin.users.action_assign_role'))}
        </button>
      `);
    }
    if (canManageUsers && scope?.isGlobal) {
      actionButtons.push(`
        <button type="button" class="component-button component-button--h34" data-action="enroll-app" data-user-id="${u.id}">
          ${escapeHtml(i18n.t('admin.users.action_enroll_app'))}
        </button>
      `);
    }
    if (canManageUsers && u.id !== currentUser?.id) {
      const nextStatus = effectiveStatus === 'active' ? 'suspended' : 'active';
      const toggleLabel = effectiveStatus === 'active'
        ? i18n.t('admin.users.action_suspend')
        : i18n.t('admin.users.action_activate');
      const toggleClass = effectiveStatus === 'active' ? 'component-button--danger' : 'component-button--black';
      actionButtons.push(`
        <button type="button" class="component-button component-button--h34 ${toggleClass}" data-action="toggle-status" data-user-id="${u.id}" data-next-status="${escapeHtml(nextStatus)}">
          ${escapeHtml(toggleLabel)}
        </button>
      `);
    }

    return `
      <tr data-ref="user-row-${u.id}">
        <td class="component-table__cell--truncate">
          <div class="component-inline-row component-inline-row--md">
            <div class="component-avatar component-avatar--sm">
              <img class="component-avatar__img" src="${escapeHtml(avatarSrc)}" alt="${escapeHtml(u.username)}" referrerpolicy="no-referrer" />
            </div>
            <div class="component-table__badge-stack">
              <span class="component-badge component-badge--sm component-badge--truncate" title="${escapeHtml(u.username)}">${escapeHtml(u.username)}</span>
              <span class="component-badge component-badge--sm component-badge--truncate" title="${escapeHtml(u.email)}">${escapeHtml(u.email)}</span>
            </div>
          </div>
        </td>
        <td>${appsHtml}</td>
        <td>${rolesHtml}</td>
        <td>
          <span class="component-badge component-badge--sm">
            ${escapeHtml(formatStatusLabel(effectiveStatus))}
          </span>
        </td>
        ${(canManageUsers || canAssignRoles) ? `<td><div class="component-table__actions">${actionButtons.join('')}</div></td>` : ''}
      </tr>
    `;
  }).join('');

  const renderRows = () => {
    if (!tbody || !tableWrapper || !emptyHost) return;

    if (usersCache.length === 0) {
      hideElement(tableWrapper);
      tbody.innerHTML = '';
      renderEmptyState({
        container: emptyHost,
        dataRef: 'users-empty-state',
        desc: i18n.t('admin.users.empty_desc'),
        graphicType: searchQuery.trim() || activeStatus !== 'all' ? 'search' : 'users',
        isTable: true,
        title: i18n.t('admin.users.empty_title'),
      });
      return;
    }

    removeEmptyState(emptyHost, 'users-empty-state');
    showElement(tableWrapper);

    tbody.innerHTML = buildUserRowsHtml(usersCache);
  };

  const scrollController = setupInfiniteScroll({
    hasMore: () => hasMore,
    loadingText: i18n.t('common.loading'),
    onLoadMore: async () => {
      await loadUsers(false);
    },
    root: scrollRoot,
    sentinel: sentinelEl,
  });

  const loadUsers = async (reset = true) => {
    const currentSeq = reset ? ++requestSeq : requestSeq;
    const reqOffset = reset ? 0 : usersCache.length;
    if (reset) {
      hasMore = false;
    }
    try {
      const params = new URLSearchParams({
        app: scopeCode,
        limit: String(USERS_PAGE_SIZE),
        offset: String(reqOffset),
      });
      if (searchQuery.trim()) {
        params.set('search', searchQuery.trim());
      }
      if (activeStatus !== 'all') {
        params.set('status', activeStatus);
      }
      const res = await getApi<{ hasMore?: boolean; ok?: boolean; users?: AdminUserRow[] }>(`/api/admin/users?${params.toString()}`);
      if (currentSeq !== requestSeq) return;
      if (res.ok && Array.isArray(res.users)) {
        if (reset) {
          usersCache = res.users;
          renderRows();
          hasMore = Boolean(res.hasMore);
        } else {
          const seenIds = new Set(usersCache.map((u) => u.id));
          const incoming = res.users.filter((u) => !seenIds.has(u.id));
          if (incoming.length > 0) {
            usersCache.push(...incoming);
            tbody?.insertAdjacentHTML('beforeend', buildUserRowsHtml(incoming));
          }
          hasMore = Boolean(res.hasMore) && incoming.length > 0;
        }
      }
    } catch {
      if (currentSeq !== requestSeq) return;
      hasMore = false;
      toast.error(i18n.t('common.error'));
    }
    scrollController.refresh();
  };

  registerViewCleanup(container, () => {
    scrollController.destroy();
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  });

  const openAssignRoleModal = async (targetUser: AdminUserRow) => {
    const { roles } = await ensureCatalogs();
    const availableRoles = roles.filter((r) => isSuperAdmin || r.code !== 'SUPER_ADMIN');
    const accessibleScopes = adminContextService.getAccessibleScopes().filter((s) => s.permissions.includes('admin:roles:assign'));

    const roleSelectId = 'admin-assign-role-select';
    const scopeSelectId = 'admin-assign-scope-select';

    const bodyHtml = `
      <div class="component-form-stack">
        <div class="component-form-group">
          <label class="component-form-label" for="${roleSelectId}">${escapeHtml(i18n.t('admin.users.modal_assign_role_select'))}</label>
          <select class="component-select" id="${roleSelectId}" data-ref="select-assign-role">
            ${availableRoles.map((r) => `<option value="${escapeHtml(r.code)}">${escapeHtml(formatRoleLabel(r.code, r.name))} (${escapeHtml(r.code)})</option>`).join('')}
          </select>
        </div>
        <div class="component-form-group">
          <label class="component-form-label" for="${scopeSelectId}">${escapeHtml(i18n.t('admin.users.modal_assign_scope_select'))}</label>
          <select class="component-select" id="${scopeSelectId}" data-ref="select-assign-scope">
            ${accessibleScopes.map((s) => `
              <option value="${escapeHtml(s.code)}"${s.code === scopeCode ? ' selected' : ''}>
                ${escapeHtml(s.isGlobal ? i18n.t('admin.users.scope_global_option') : s.name)}
              </option>
            `).join('')}
          </select>
        </div>
      </div>
    `;

    openModal({
      bodyHtml,
      confirmText: i18n.t('admin.users.modal_assign_role_btn'),
      onConfirm: async (inst) => {
        inst.clearError();
        const roleSelect = inst.body.querySelector<HTMLSelectElement>('[data-ref="select-assign-role"]');
        const scopeSelect = inst.body.querySelector<HTMLSelectElement>('[data-ref="select-assign-scope"]');
        const roleCode = roleSelect?.value || '';
        const targetScope = scopeSelect?.value || scopeCode;
        if (!roleCode) return false;

        inst.setConfirmLoading(true);
        try {
          const res = await postApi<{ message?: string; ok?: boolean }>(`/api/admin/users/${targetUser.id}/roles`, {
            roleCode,
            targetScope,
          });
          if (!res.ok) {
            inst.showError(res.message || i18n.t('common.error'));
            inst.setConfirmLoading(false);
            return false;
          }
          toast.success(i18n.t('admin.users.role_assigned'));
          await loadUsers();
          return true;
        } catch {
          inst.showError(i18n.t('common.error'));
          inst.setConfirmLoading(false);
          return false;
        }
      },
      title: i18n.t('admin.users.modal_assign_title', { user: targetUser.username }),
    });
  };

  const openEnrollAppModal = async (targetUser: AdminUserRow) => {
    const { apps } = await ensureCatalogs();
    const publicApps = apps.filter((a) => !a.isAdminApp && a.isActive);
    const selectId = 'admin-enroll-app-select';

    const bodyHtml = `
      <div class="component-form-stack">
        <div class="component-form-group">
          <label class="component-form-label" for="${selectId}">${escapeHtml(i18n.t('admin.users.enroll_app_select'))}</label>
          <select class="component-select" id="${selectId}" data-ref="select-enroll-app">
            ${publicApps.map((a) => `<option value="${escapeHtml(a.code)}">${escapeHtml(a.name)}</option>`).join('')}
          </select>
        </div>
      </div>
    `;

    openModal({
      bodyHtml,
      confirmText: i18n.t('admin.users.enroll_app_btn'),
      onConfirm: async (inst) => {
        inst.clearError();
        const select = inst.body.querySelector<HTMLSelectElement>('[data-ref="select-enroll-app"]');
        const appCode = select?.value || '';
        if (!appCode) return false;

        inst.setConfirmLoading(true);
        try {
          const res = await postApi<{ message?: string; ok?: boolean }>(`/api/admin/users/${targetUser.id}/apps`, {
            appCode,
          });
          if (!res.ok) {
            inst.showError(res.message || i18n.t('common.error'));
            inst.setConfirmLoading(false);
            return false;
          }
          toast.success(i18n.t('admin.users.enroll_app_success'));
          await loadUsers();
          return true;
        } catch {
          inst.showError(i18n.t('common.error'));
          inst.setConfirmLoading(false);
          return false;
        }
      },
      title: i18n.t('admin.users.enroll_app_title'),
    });
  };

  if (searchInput) {
    searchInput.addEventListener('input', () => {
      searchQuery = searchInput.value;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        loadUsers();
      }, 250);
    });
  }

  statusTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      const next = tab.getAttribute('data-status-filter') || 'all';
      if (next === activeStatus) return;
      activeStatus = next;
      statusTabs.forEach((t) => t.classList.toggle('is-active', t === tab));
      loadUsers();
    });
  });

  if (tbody) {
    tbody.addEventListener('click', (e) => {
      const target = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-action]');
      if (!target) return;

      const action = target.getAttribute('data-action');
      const userId = Number(target.getAttribute('data-user-id'));
      const userObj = usersCache.find((u) => u.id === userId);
      if (!userObj) return;

      if (action === 'assign-role') {
        openAssignRoleModal(userObj);
        return;
      }

      if (action === 'enroll-app') {
        openEnrollAppModal(userObj);
        return;
      }

      if (action === 'toggle-status') {
        const nextStatus = target.getAttribute('data-next-status') || '';
        if (!nextStatus) return;
        openConfirmModal({
          description: i18n.t('admin.users.confirm_status_desc', {
            status: formatStatusLabel(nextStatus),
            user: userObj.username,
          }),
          isDanger: nextStatus !== 'active',
          onConfirm: async (inst) => {
            inst.setConfirmLoading(true);
            try {
              const res = await patchApi<{ message?: string; ok?: boolean }>(
                `/api/admin/users/${userObj.id}/status?app=${encodeURIComponent(scopeCode)}`,
                { status: nextStatus }
              );
              if (!res.ok) {
                toast.error(res.message || i18n.t('common.error'));
                return true;
              }
              toast.success(i18n.t('admin.users.status_updated'));
              await loadUsers();
              return true;
            } catch {
              toast.error(i18n.t('common.error'));
              return true;
            }
          },
          title: i18n.t('admin.users.confirm_status_title'),
        });
        return;
      }

      if (action === 'revoke-role') {
        const roleCode = target.getAttribute('data-role-code') || '';
        const targetScope = target.getAttribute('data-role-scope') || 'global';
        if (!roleCode) return;

        const roleLabel = formatRoleLabel(roleCode, roleCode);
        const scopeLabel = targetScope === 'global' ? i18n.t('admin.roles.scope_global') : targetScope;

        openConfirmModal({
          description: i18n.t('admin.users.confirm_revoke_desc', {
            role: roleLabel,
            scope: scopeLabel,
            user: userObj.username,
          }),
          isDanger: true,
          onConfirm: async (inst) => {
            inst.setConfirmLoading(true);
            try {
              const res = await deleteApi<{ message?: string; ok?: boolean }>(
                `/api/admin/users/${userObj.id}/roles`,
                { roleCode, targetScope }
              );
              if (!res.ok) {
                toast.error(res.message || i18n.t('common.error'));
                return true;
              }
              toast.success(i18n.t('admin.users.role_revoked'));
              await loadUsers();
              return true;
            } catch {
              toast.error(i18n.t('common.error'));
              return true;
            }
          },
          title: i18n.t('admin.users.confirm_revoke_title'),
        });
      }
    });
  }

  await loadUsers();
  return container;
}

export {
  createUsersView
};
