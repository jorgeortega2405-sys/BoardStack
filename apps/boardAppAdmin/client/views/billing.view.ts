import { adminContextService } from '../services/admin-context.service.js';
import { escapeHtml, removeEmptyState, renderEmptyState } from '../utils/dom.util.js';
import { getApi } from '../services/api.service.js';
import { i18n } from '../i18n/i18n.service.js';

interface BillingUserRef {
  email: string;
  username: string;
}

interface BillingSubscriptionRow {
  amount: number;
  billingPeriod: string;
  billingType: string;
  cancelAtPeriodEnd: boolean;
  createdAt: string;
  currency: string;
  currentPeriodEnd: string | null;
  id: number;
  planId: string;
  status: string;
  user: BillingUserRef;
  userId: number;
}

interface BillingPurchaseRow {
  amountTotal: number;
  billingPeriod: string;
  billingType: string;
  createdAt: string;
  currency: string;
  id: number;
  planId: string;
  reference: string;
  status: string;
  user: BillingUserRef;
  userId: number;
}

interface BillingSummaryData {
  activeSubscriptions: number;
  proUsers: number;
  totalPurchases: number;
  totalRevenue: number;
}

function getStatusBadgeClass(status: string): string {
  if (status === 'active' || status === 'completed') return 'component-badge--success';
  if (status === 'pending') return 'component-badge--warning';
  if (status === 'cancelled') return 'component-badge--danger';
  return 'component-badge--neutral';
}

function formatStatusLabel(status: string): string {
  const key = `admin.statuses.${status}`;
  const translated = i18n.t(key);
  return translated && translated !== key ? translated : status;
}

function formatPeriodLabel(period: string): string {
  const key = `admin.billing.period_${period}`;
  const translated = i18n.t(key);
  return translated && translated !== key ? translated : period;
}

function formatDateValue(iso: string | null): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleDateString(i18n.getLanguage(), {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return iso;
  }
}

async function createBillingView(): Promise<HTMLElement> {
  const container = document.createElement('div');
  container.className = 'component-container component-container--dashboard';
  container.setAttribute('data-ref', 'admin-billing-layout');

  const scope = adminContextService.getActiveScope();
  const scopeCode = scope?.code || 'global';

  container.innerHTML = `
    <div class="component-header component-header--row" data-ref="billing-header">
      <div class="component-header__text">
        <h1 class="component-title" data-ref="billing-title">${escapeHtml(i18n.t('admin.billing.title'))}</h1>
        <p class="component-subtitle" data-ref="billing-subtitle">${escapeHtml(i18n.t('admin.billing.subtitle'))}</p>
      </div>
    </div>
    <div data-ref="billing-content"></div>
  `;

  const contentHost = container.querySelector<HTMLElement>('[data-ref="billing-content"]');
  if (!contentHost) return container;

  try {
    const res = await getApi<{
      ok?: boolean;
      purchases?: BillingPurchaseRow[];
      subscriptions?: BillingSubscriptionRow[];
      summary?: BillingSummaryData;
    }>(`/api/admin/billing?app=${encodeURIComponent(scopeCode)}`);

    if (!res.ok || !res.summary) {
      renderEmptyState({
        container: contentHost,
        dataRef: 'billing-empty-state',
        desc: i18n.t('admin.billing.empty_desc'),
        title: i18n.t('admin.billing.empty_title'),
      });
      return container;
    }

    removeEmptyState(contentHost, 'billing-empty-state');
    const s = res.summary;
    const subs = Array.isArray(res.subscriptions) ? res.subscriptions : [];
    const purchases = Array.isArray(res.purchases) ? res.purchases : [];

    contentHost.innerHTML = `
      <div class="component-form-stack">
        <div class="component-stat-grid" data-ref="billing-kpis">
          <div class="component-stat-card">
            <div class="component-stat-card__header">
              <span class="component-stat-card__label">${escapeHtml(i18n.t('admin.billing.kpi_active_subs'))}</span>
              <div class="component-stat-card__icon"><svg class="component-icon" aria-hidden="true"><use href="/icons.svg#credit_card"></use></svg></div>
            </div>
            <div class="component-stat-card__value">${escapeHtml(String(s.activeSubscriptions))}</div>
          </div>
          <div class="component-stat-card">
            <div class="component-stat-card__header">
              <span class="component-stat-card__label">${escapeHtml(i18n.t('admin.billing.kpi_pro_users'))}</span>
              <div class="component-stat-card__icon"><svg class="component-icon" aria-hidden="true"><use href="/icons.svg#star"></use></svg></div>
            </div>
            <div class="component-stat-card__value">${escapeHtml(String(s.proUsers))}</div>
          </div>
          <div class="component-stat-card">
            <div class="component-stat-card__header">
              <span class="component-stat-card__label">${escapeHtml(i18n.t('admin.billing.kpi_purchases'))}</span>
              <div class="component-stat-card__icon"><svg class="component-icon" aria-hidden="true"><use href="/icons.svg#receipt_long"></use></svg></div>
            </div>
            <div class="component-stat-card__value">${escapeHtml(String(s.totalPurchases))}</div>
          </div>
          <div class="component-stat-card">
            <div class="component-stat-card__header">
              <span class="component-stat-card__label">${escapeHtml(i18n.t('admin.billing.kpi_revenue'))}</span>
              <div class="component-stat-card__icon"><svg class="component-icon" aria-hidden="true"><use href="/icons.svg#credit_card"></use></svg></div>
            </div>
            <div class="component-stat-card__value">$${Number(s.totalRevenue || 0).toFixed(2)}</div>
          </div>
        </div>

        <div class="component-group">
          <div class="component-item component-item--stacked">
            <h2 class="component-item__title">${escapeHtml(i18n.t('admin.billing.subscriptions_title'))}</h2>
          </div>
        </div>
        <div class="component-table-wrapper" data-ref="billing-subs-wrapper">
          <table class="component-table" data-ref="billing-subs-table">
            <thead>
              <tr>
                <th>${escapeHtml(i18n.t('admin.billing.col_user'))}</th>
                <th>${escapeHtml(i18n.t('admin.billing.col_plan'))}</th>
                <th>${escapeHtml(i18n.t('admin.billing.col_period'))}</th>
                <th>${escapeHtml(i18n.t('admin.billing.col_amount'))}</th>
                <th>${escapeHtml(i18n.t('admin.billing.col_status'))}</th>
                <th>${escapeHtml(i18n.t('admin.billing.col_date'))}</th>
              </tr>
            </thead>
            <tbody>
              ${subs.map((row) => `
                <tr>
                  <td>
                    <div class="component-table__primary">${escapeHtml(row.user.username)}</div>
                    <div class="component-table__subtext">${escapeHtml(row.user.email)}</div>
                  </td>
                  <td><span class="component-table__primary">${escapeHtml(row.planId)}</span></td>
                  <td>${escapeHtml(formatPeriodLabel(row.billingPeriod))}</td>
                  <td>$${Number(row.amount || 0).toFixed(2)} ${escapeHtml(String(row.currency || '').toUpperCase())}</td>
                  <td><span class="component-badge component-badge--pill ${getStatusBadgeClass(row.status)}">${escapeHtml(formatStatusLabel(row.status))}</span></td>
                  <td>${escapeHtml(formatDateValue(row.createdAt))}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>

        <div class="component-group">
          <div class="component-item component-item--stacked">
            <h2 class="component-item__title">${escapeHtml(i18n.t('admin.billing.purchases_title'))}</h2>
          </div>
        </div>
        <div class="component-table-wrapper" data-ref="billing-purchases-wrapper">
          <table class="component-table" data-ref="billing-purchases-table">
            <thead>
              <tr>
                <th>${escapeHtml(i18n.t('admin.billing.col_user'))}</th>
                <th>${escapeHtml(i18n.t('admin.billing.col_plan'))}</th>
                <th>${escapeHtml(i18n.t('admin.billing.col_reference'))}</th>
                <th>${escapeHtml(i18n.t('admin.billing.col_amount'))}</th>
                <th>${escapeHtml(i18n.t('admin.billing.col_status'))}</th>
                <th>${escapeHtml(i18n.t('admin.billing.col_date'))}</th>
              </tr>
            </thead>
            <tbody>
              ${purchases.map((row) => `
                <tr>
                  <td>
                    <div class="component-table__primary">${escapeHtml(row.user.username)}</div>
                    <div class="component-table__subtext">${escapeHtml(row.user.email)}</div>
                  </td>
                  <td><span class="component-table__primary">${escapeHtml(row.planId)}</span></td>
                  <td><span class="component-table__subtext">${escapeHtml(row.reference)}</span></td>
                  <td>$${Number(row.amountTotal || 0).toFixed(2)} ${escapeHtml(String(row.currency || '').toUpperCase())}</td>
                  <td><span class="component-badge component-badge--pill ${getStatusBadgeClass(row.status)}">${escapeHtml(formatStatusLabel(row.status))}</span></td>
                  <td>${escapeHtml(formatDateValue(row.createdAt))}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  } catch {
    renderEmptyState({
      container: contentHost,
      dataRef: 'billing-empty-state',
      desc: i18n.t('admin.billing.empty_desc'),
      title: i18n.t('admin.billing.empty_title'),
    });
  }

  return container;
}

export {
  createBillingView
};
