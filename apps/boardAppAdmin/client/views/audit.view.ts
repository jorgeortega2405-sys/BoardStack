import { adminContextService } from '../services/admin-context.service.js';
import { escapeHtml, hideElement, registerViewCleanup, removeEmptyState, renderEmptyState, setupInfiniteScroll, showElement } from '../utils/dom.util.js';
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
    <div class="component-infinite-sentinel is-hidden" data-ref="audit-sentinel"></div>
  `;

  const AUDIT_PAGE_SIZE = 25;
  const tableWrapper = container.querySelector<HTMLElement>('[data-ref="audit-table-wrapper"]');
  const tbody = container.querySelector<HTMLElement>('[data-ref="audit-tbody"]');
  const emptyHost = container.querySelector<HTMLElement>('[data-ref="audit-empty-host"]');
  const sentinelEl = container.querySelector<HTMLElement>('[data-ref="audit-sentinel"]');
  const scrollRoot = document.querySelector<HTMLElement>('[data-ref="scrollable-body"]');

  let logsCache: AuditLogRow[] = [];
  let hasMore = false;

  const buildRowsHtml = (rows: AuditLogRow[]) => rows.map((row) => {
    const actorName = row.actorUsername || i18n.t('admin.audit.system_actor');
    const scopeLabel = row.appCode === 'global' ? i18n.t('admin.topbar.global_scope') : row.appName;
    const targetLabel = row.targetUsername
      ? `${row.targetUsername} (${row.resourceType})`
      : `${row.resourceType}${row.resourceId ? ` #${row.resourceId}` : ''}`;
    const detailsText = row.details ? JSON.stringify(row.details) : '—';

    return `
      <tr data-ref="audit-row-${row.id}">
        <td><span class="component-badge component-badge--sm">${escapeHtml(formatAuditDate(row.createdAt))}</span></td>
        <td class="component-table__cell--truncate">
          <div class="component-table__badge-stack">
            <span class="component-badge component-badge--sm component-badge--truncate" title="${escapeHtml(actorName)}">${escapeHtml(actorName)}</span>
            ${row.actorEmail ? `<span class="component-badge component-badge--sm component-badge--truncate" title="${escapeHtml(row.actorEmail)}">${escapeHtml(row.actorEmail)}</span>` : ''}
          </div>
        </td>
        <td><span class="component-badge component-badge--sm">${escapeHtml(row.action)}</span></td>
        <td><span class="component-badge component-badge--sm">${escapeHtml(scopeLabel)}</span></td>
        <td class="component-table__cell--truncate">
          <div class="component-table__badge-stack">
            <span class="component-badge component-badge--sm component-badge--truncate" title="${escapeHtml(targetLabel)}">${escapeHtml(targetLabel)}</span>
            ${row.ipAddress ? `<span class="component-badge component-badge--sm">${escapeHtml(row.ipAddress)}</span>` : ''}
          </div>
        </td>
        <td class="component-table__cell--truncate"><span class="component-badge component-badge--sm component-badge--truncate" title="${escapeHtml(detailsText)}">${escapeHtml(detailsText)}</span></td>
      </tr>
    `;
  }).join('');

  const loadAuditPage = async (reset: boolean) => {
    const reqOffset = reset ? 0 : logsCache.length;
    try {
      const res = await getApi<{ hasMore?: boolean; logs?: AuditLogRow[]; ok?: boolean }>(
        `/api/admin/audit?app=${encodeURIComponent(scopeCode)}&limit=${AUDIT_PAGE_SIZE}&offset=${reqOffset}`
      );
      const batch = res.ok && Array.isArray(res.logs) ? res.logs : [];

      if (tableWrapper && tbody && emptyHost) {
        if (reset) {
          logsCache = [...batch];
          if (logsCache.length === 0) {
            hideElement(tableWrapper);
            tbody.innerHTML = '';
            renderEmptyState({
              container: emptyHost,
              dataRef: 'audit-empty-state',
              desc: i18n.t('admin.audit.empty_desc'),
              graphicType: 'audit',
              isTable: true,
              title: i18n.t('admin.audit.empty_title'),
            });
          } else {
            removeEmptyState(emptyHost, 'audit-empty-state');
            showElement(tableWrapper);
            tbody.innerHTML = buildRowsHtml(logsCache);
          }
          hasMore = Boolean(res.hasMore);
        } else {
          const seenIds = new Set(logsCache.map((r) => r.id));
          const incoming = batch.filter((r) => !seenIds.has(r.id));
          if (incoming.length > 0) {
            logsCache.push(...incoming);
            tbody.insertAdjacentHTML('beforeend', buildRowsHtml(incoming));
          }
          hasMore = Boolean(res.hasMore) && incoming.length > 0;
        }
      }
    } catch {
      hasMore = false;
      if (reset && tableWrapper && emptyHost) {
        hideElement(tableWrapper);
        renderEmptyState({
          container: emptyHost,
          dataRef: 'audit-empty-state',
          desc: i18n.t('admin.audit.empty_desc'),
          graphicType: 'error',
          isTable: true,
          title: i18n.t('admin.audit.empty_title'),
        });
      }
    }
  };

  const scrollController = setupInfiniteScroll({
    hasMore: () => hasMore,
    loadingText: i18n.t('common.loading'),
    onLoadMore: async () => {
      await loadAuditPage(false);
    },
    root: scrollRoot,
    sentinel: sentinelEl,
  });

  registerViewCleanup(container, () => {
    scrollController.destroy();
  });

  await loadAuditPage(true);
  scrollController.refresh();

  return container;
}

export {
  createAuditView
};
