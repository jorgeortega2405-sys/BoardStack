import { escapeHtml } from '../utils/dom.util.js';
import { i18n } from '../i18n/i18n.service.js';

async function createNotFoundView(navigate: (path: string) => void): Promise<HTMLElement> {
  const container = document.createElement('div');
  container.className = 'component-container component-container--narrow';
  container.setAttribute('data-ref', 'not-found-layout');

  container.innerHTML = `
    <div class="component-empty-state" data-ref="not-found-state">
      <span class="component-badge component-badge--sm" data-ref="not-found-code">${escapeHtml(i18n.t('not_found.code'))}</span>
      <h1 class="component-empty-state-title" data-ref="not-found-title">${escapeHtml(i18n.t('not_found.title'))}</h1>
      <p class="component-empty-state-desc" data-ref="not-found-desc">${escapeHtml(i18n.t('not_found.description'))}</p>
      <div class="component-empty-state__actions" data-ref="not-found-actions">
        <button type="button" class="component-button component-button--h40 component-button--black" data-ref="btn-not-found-home">
          ${escapeHtml(i18n.t('not_found.back_home'))}
        </button>
      </div>
    </div>
  `;

  const backHomeBtn = container.querySelector<HTMLButtonElement>('[data-ref="btn-not-found-home"]');
  backHomeBtn?.addEventListener('click', () => {
    navigate('/');
  });

  return container;
}

export {
  createNotFoundView
};
