import { adminContextService } from '../services/admin-context.service.js';
import { escapeHtml, hideElement, removeEmptyState, renderEmptyState, showElement } from '../utils/dom.util.js';
import { getApi } from '../services/api.service.js';
import { i18n } from '../i18n/i18n.service.js';

interface AuditLogRow {
  action: string;
  actorEmail: string | null;
  actorUsername: string | null;
  appCode: string;
  appName: string;
  createdAt: string;
  details: Record<string, any> | null;
  id: number;
  ipAddress: string | null;
  resourceId: string | null;
  resourceType: string;
  targetEmail: string | null;
  targetUsername: string | null;
}

function formatAuditDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString(i18n.getLanguage(), {
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return iso;
  }
}

async function createAuditView(): Promise<HTMLElement> {
  const container = document.createElement('div');
  container.className = 'component-container component-container--dashboard';
  container.setAttribute('data-ref', 'admin-audit-layout');

  const scope = adminContextService.getActiveScope();
  const scopeCode = scope?.code || 'global';

  container.innerHTML = `
    <div class="component-header component-header--row" data-ref="audit-header">
      <div class="component-header__text">
        <h1 class="component-title" data-ref="audit-title">${escapeHtml(i18n.t('admin.audit.title'))}</h1>
        <p class="component-subtitle" data-ref="audit-subtitle">${escapeHtml(i18n.t('admin.audit.subtitle'))}</p>
      </div>
    </div>

    <div class="component-table-wrapper" data-ref="audit-table-wrapper">
      <table class="component-table" data-ref="audit-table">
        <thead>
          <tr>
            <th>${escapeHtml(i18n.t('admin.audit.col_date'))}</th>
            <th>${escapeHtml(i18n.t('admin.audit.col_actor'))}</th>
            <th>${escapeHtml(i18n.t('admin.audit.col_action'))}</th>
            <th>${escapeHtml(i18n.t('admin.audit.col_scope'))}</th>
            <th>${escapeHtml(i18n.t('admin.audit.col_target'))}</th>
            <th>${escapeHtml(i18n.t('admin.audit.col_details'))}</th>
          </tr>
        </thead>
        <tbody data-ref="audit-tbody"></tbody>
      </table>
    </div>
    <div data-ref="audit-empty-host"></div>
  `;

  const tableWrapper = container.querySelector<HTMLElement>('[data-ref="audit-table-wrapper"]');
  const tbody = container.querySelector<HTMLElement>('[data-ref="audit-tbody"]');
  const emptyHost = container.querySelector<HTMLElement>('[data-ref="audit-empty-host"]');

  try {
    const res = await getApi<{ logs?: AuditLogRow[]; ok?: boolean }>(
      `/api/admin/audit?app=${encodeURIComponent(scopeCode)}`
    );
    const logs = res.ok && Array.isArray(res.logs) ? res.logs : [];

    if (tableWrapper && tbody && emptyHost) {
      if (logs.length === 0) {
        hideElement(tableWrapper);
        tbody.innerHTML = '';
        renderEmptyState({
          container: emptyHost,
          dataRef: 'audit-empty-state',
          desc: i18n.t('admin.audit.empty_desc'),
          isTable: true,
          title: i18n.t('admin.audit.empty_title'),
        });
      } else {
        removeEmptyState(emptyHost, 'audit-empty-state');
        showElement(tableWrapper);
        tbody.innerHTML = logs.map((row) => {
          const actorName = row.actorUsername || i18n.t('admin.audit.system_actor');
          const scopeLabel = row.appCode === 'global' ? i18n.t('admin.topbar.global_scope') : row.appName;
          const targetLabel = row.targetUsername
            ? `${row.targetUsername} (${row.resourceType})`
            : `${row.resourceType}${row.resourceId ? ` #${row.resourceId}` : ''}`;
          const detailsText = row.details ? JSON.stringify(row.details) : '—';

          return `
            <tr data-ref="audit-row-${row.id}">
              <td>${escapeHtml(formatAuditDate(row.createdAt))}</td>
              <td>
                <div class="component-table__primary">${escapeHtml(actorName)}</div>
                ${row.actorEmail ? `<div class="component-table__subtext">${escapeHtml(row.actorEmail)}</div>` : ''}
              </td>
              <td><span class="component-badge component-badge--pill component-badge--info">${escapeHtml(row.action)}</span></td>
              <td><span class="component-badge component-badge--pill component-badge--neutral">${escapeHtml(scopeLabel)}</span></td>
              <td>
                <div class="component-table__primary">${escapeHtml(targetLabel)}</div>
                ${row.ipAddress ? `<div class="component-table__subtext">${escapeHtml(row.ipAddress)}</div>` : ''}
              </td>
              <td><span class="component-table__subtext">${escapeHtml(detailsText)}</span></td>
            </tr>
          `;
        }).join('');
      }
    }
  } catch {
    if (tableWrapper && emptyHost) {
      hideElement(tableWrapper);
      renderEmptyState({
        container: emptyHost,
        dataRef: 'audit-empty-state',
        desc: i18n.t('admin.audit.empty_desc'),
        isTable: true,
        title: i18n.t('admin.audit.empty_title'),
      });
    }
  }

  return container;
}

export {
  createAuditView
};
