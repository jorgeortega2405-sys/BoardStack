import { escapeHtml } from '../utils/dom.util.js';
import { i18n } from '../i18n/i18n.service.js';

function renderPromptModalBody(placeholder = '', defaultValue = '', inputType = 'text'): string {
  const displayPlaceholder = placeholder || i18n.t('modal.enter_value');
  return `
    <div class="modal-form-vertical" data-ref="modal-prompt-fields">
      <label class="field" data-ref="field-prompt-input">
        <input type="${inputType}" class="field__input" data-ref="input-prompt-value" placeholder=" " value="${escapeHtml(defaultValue)}" />
        <span class="field__label" data-ref="label-prompt-input">${escapeHtml(displayPlaceholder)}</span>
      </label>
    </div>
  `;
}

function renderMessageModalBody(message: string): string {
  return `
    <div class="modal-card__message" data-ref="modal-message">
      ${escapeHtml(message)}
    </div>
  `;
}

export {
  renderMessageModalBody,
  renderPromptModalBody
};
