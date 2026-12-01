import { adminContextService } from '../services/admin-context.service.js';
import { escapeHtml } from '../utils/dom.util.js';
import { getApi } from '../services/api.service.js';
import { i18n } from '../i18n/i18n.service.js';

interface StatCardSpec {
  icon: string;
  label: string;
  meta: string;
  value: string;
}

function renderStatCard(stat: StatCardSpec): string {
  return `
    <div class="component-stat-card" data-ref="overview-stat-card">
      <div class="component-stat-card__header">
        <span class="component-stat-card__label">${escapeHtml(stat.label)}</span>
        <div class="component-stat-card__icon">
          <svg class="component-icon" aria-hidden="true"><use href="/icons.svg#${escapeHtml(stat.icon)}"></use></svg>
        </div>
      </div>
      <div class="component-stat-card__value">${escapeHtml(stat.value)}</div>
      <div class="component-stat-card__meta">${escapeHtml(stat.meta)}</div>
    </div>
  `;
}

async function createOverviewView(onNavigate: (path: string) => void): Promise<HTMLElement> {
  const container = document.createElement('div');
  container.className = 'component-container component-container--dashboard';
  container.setAttribute('data-ref', 'admin-overview-layout');

  const scope = adminContextService.getActiveScope();
  const scopeCode = scope?.code || 'global';
  const scopeName = scope?.isGlobal ? i18n.t('admin.topbar.global_scope') : (scope?.name || '');

  const title = scope?.isGlobal
    ? i18n.t('admin.overview.title_global')
    : i18n.t('admin.overview.title_app', { app: scopeName });
  const subtitle = scope?.isGlobal
    ? i18n.t('admin.overview.subtitle_global')
    : i18n.t('admin.overview.subtitle_app', { app: scopeName });

  container.innerHTML = `
    <div class="component-header component-header--row" data-ref="overview-header">
      <div class="component-header__text">
        <h1 class="component-title" data-ref="overview-title">${escapeHtml(title)}</h1>
        <p class="component-subtitle" data-ref="overview-subtitle">${escapeHtml(subtitle)}</p>
      </div>
    </div>
    <div class="component-stat-grid" data-ref="overview-stats"></div>
    <div class="component-group" data-ref="overview-roles-group">
      <div class="component-item component-item--stacked">
        <h2 class="component-item__title">${i18n.t('admin.overview.active_roles_title')}</h2>
        <div class="component-chip-list" data-ref="overview-role-chips"></div>
      </div>
    </div>
    <div class="component-group" data-ref="overview-modules-group">
      <div class="component-item component-item--stacked">
        <h2 class="component-item__title">${i18n.t('admin.overview.available_modules_title')}</h2>
        <div class="component-grid--cards" data-ref="overview-module-cards"></div>
      </div>
    </div>
  `;

  const statsEl = container.querySelector<HTMLElement>('[data-ref="overview-stats"]');
  const rolesEl = container.querySelector<HTMLElement>('[data-ref="overview-role-chips"]');
  const modulesEl = container.querySelector<HTMLElement>('[data-ref="overview-module-cards"]');

  if (rolesEl && scope) {
    rolesEl.innerHTML = scope.roles
      .map((rc) => {
        const localized = i18n.t(`roles.${rc}`);
        const label = localized && localized !== `roles.${rc}` ? localized : rc;
        return `<span class="component-chip">${escapeHtml(label)}</span>`;
      })
      .join('');
  }

  if (modulesEl && scope) {
    modulesEl.innerHTML = scope.pages
      .filter((p) => p.route_path !== '/')
      .map((page) => `
        <div class="component-stat-card" data-ref="module-card-${escapeHtml(page.module_key)}">
          <div class="component-stat-card__header">
            <span class="component-item__title">${escapeHtml(i18n.t(page.label_key))}</span>
            <div class="component-stat-card__icon">
              <svg class="component-icon" aria-hidden="true"><use href="/icons.svg#${escapeHtml(page.icon)}"></use></svg>
            </div>
          </div>
          <div class="component-stat-card__meta">${escapeHtml(page.route_path)}</div>
          <div class="component-item__actions">
            <button type="button" class="component-button component-button--h34" data-ref="btn-open-${escapeHtml(page.module_key)}" data-module-route="${escapeHtml(page.route_path)}">
              ${i18n.t('admin.overview.open_module')}
            </button>
          </div>
        </div>
      `)
      .join('');

    modulesEl.querySelectorAll<HTMLButtonElement>('[data-module-route]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const route = btn.getAttribute('data-module-route');
        if (route) {
          onNavigate(route);
        }
      });
    });
  }

  try {
    const res = await getApi<{ ok?: boolean; overview?: any }>(`/api/admin/overview?app=${encodeURIComponent(scopeCode)}`);
    if (res.ok && res.overview && statsEl) {
      const o = res.overview;
      const cards: StatCardSpec[] = [
        {
          icon: 'groups',
          label: i18n.t('admin.overview.kpi_total_users'),
          meta: `${i18n.t('admin.overview.kpi_active_users')}: ${o.activeUsers ?? 0}`,
          value: String(o.totalUsers ?? 0),
        },
        {
          icon: 'block',
          label: i18n.t('admin.overview.kpi_suspended_users'),
          meta: scopeName,
          value: String((o.suspendedUsers ?? 0) + (o.disabledUsers ?? 0)),
        },
      ];

      if (scopeCode === 'global') {
        cards.push(
          {
            icon: 'apps',
            label: i18n.t('admin.overview.kpi_apps'),
            meta: `${o.publicApps ?? 0} ${i18n.t('admin.apps.mode_public')}`,
            value: String(o.totalApps ?? 0),
          },
          {
            icon: 'shield',
            label: i18n.t('admin.overview.kpi_roles'),
            meta: `${i18n.t('admin.overview.kpi_assignments')}: ${o.totalAssignments ?? 0}`,
            value: String(o.totalRoles ?? 0),
          },
          {
            icon: 'receipt_long',
            label: i18n.t('admin.overview.kpi_audit'),
            meta: scopeName,
            value: String(o.totalAuditEvents ?? 0),
          }
        );
      } else {
        cards.push(
          {
            icon: 'shield',
            label: i18n.t('admin.overview.kpi_assignments'),
            meta: scopeName,
            value: String(o.effectiveAssignments ?? 0),
          },
          {
            icon: 'layers',
            label: i18n.t('admin.overview.kpi_enabled_pages'),
            meta: scopeName,
            value: String(o.enabledPages ?? 0),
          }
        );

        if (o.billingMetrics) {
          cards.push(
            {
              icon: 'star',
              label: i18n.t('admin.overview.kpi_pro_users'),
              meta: `${i18n.t('admin.billing.kpi_active_subs')}: ${o.billingMetrics.activeSubscriptions}`,
              value: String(o.billingMetrics.proUsers),
            },
            {
              icon: 'credit_card',
              label: i18n.t('admin.overview.kpi_revenue'),
              meta: `${i18n.t('admin.billing.kpi_purchases')}: ${o.billingMetrics.totalPurchases}`,
              value: `$${Number(o.billingMetrics.totalRevenue || 0).toFixed(2)}`,
            }
          );
        }
      }

      statsEl.innerHTML = cards.map(renderStatCard).join('');
    }
  } catch {}

  return container;
}

export {
  createOverviewView
};
