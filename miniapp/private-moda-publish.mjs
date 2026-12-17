// Owner-only publication of a private Moda draft to the Stambo.i Telegram channel.
// Loaded on the first click, so the app start and the Moda list stay unchanged.
// The server builds the preview; the owner may edit the title and advice, sees what
// will be sent and confirms explicitly. Nothing is sent without that confirmation.
const ERRORS = {
  private_moda_publication_disabled: 'Публикация приватных подборок пока выключена на сервере. Черновик остаётся в My Space.',
  editorial_changed: 'Текст или фото изменились после предпросмотра. Обновите предпросмотр и подтвердите заново.',
  confirmation_required: 'Нужно подтверждение предпросмотра.',
  editorial_text_invalid: 'Проверьте текст: заголовок 2–75 знаков, совет 20–1500 знаков, не больше 8 абзацев.',
  caption_too_long: 'Текст слишком длинный для подписи к фото. Сократите совет или выберите публикацию без фото.',
  draft_changed: 'Черновик изменился. Обновите список и откройте его заново.',
  draft_unavailable: 'Черновик недоступен в хранилище.',
  draft_held_or_invalid: 'Черновик не прошёл проверку перед публикацией: цены или ссылки не совпадают с данными товаров.',
  revision_required: 'Обновите список и откройте черновик заново.',
  already_published: 'Эта подборка уже опубликована. Повторная отправка заблокирована.',
  already_processing: 'Эта подборка уже отправляется.',
  delivery_unconfirmed: 'Telegram не подтвердил отправку. Повтор заблокирован, чтобы не создать дубль. Проверьте канал.',
  rejected: 'Черновик отклонён и не может быть опубликован.',
  editing_in_progress: 'Черновик сейчас редактируется. Попробуйте позже.',
  media_download_failed: 'Не удалось прочитать фото из хранилища. Ничего не отправлено.',
  media_size_invalid: 'Одно из фото имеет недопустимый размер. Ничего не отправлено.',
  media_format_invalid: 'Одно из фото имеет недопустимый формат. Ничего не отправлено.',
  telegram_configuration_required: 'Нужно проверить подключение Telegram-бота.',
  telegram_bot_not_allowed: 'У бота нет доступа к каналу.',
  telegram_bot_not_admin: 'У бота нет права публиковать в канале.',
  telegram_chat_not_found: 'Telegram не нашёл канал публикации.',
  telegram_token_invalid: 'Нужно проверить подключение Telegram-бота.',
  telegram_media_invalid: 'Telegram отклонил одно из фото.',
  caption_invalid: 'Telegram не принял разметку текста.',
  unauthorized: 'Сессия истекла. Войдите в My Space заново.',
};
export const STATUS_TEXT = {
  published: 'Опубликовано в Telegram', rejected: 'Отклонено', publishing: 'Отправка выполняется',
  uncertain: 'Отправка требует проверки · повтор заблокирован', failed: 'Последняя отправка не удалась',
};
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
export const errorText = e => (e?.name === 'TimeoutError'
  ? 'Время ожидания истекло. Проверьте статус отправки перед повтором.'
  : ERRORS[e?.message] || 'Действие не выполнено: ' + (e?.message || 'ошибка')) +
  (e?.telegramDescription ? '\nTelegram: ' + e.telegramDescription : '');

// Only <b> and https <a> survive, exactly the markup Telegram receives.
function safeHtml(html, root) {
  const doc = new DOMParser().parseFromString('<div>' + html + '</div>', 'text/html');
  const copy = (node, parent) => {
    if (node.nodeType === 3) { parent.append(node.textContent); return; }
    if (node.nodeType !== 1) return;
    let dest = parent;
    const tag = node.tagName.toLowerCase();
    if (tag === 'b' || tag === 'a') {
      dest = document.createElement(tag);
      if (tag === 'a') {
        try {
          const url = new URL(node.getAttribute('href'));
          if (url.protocol !== 'https:') return;
          Object.assign(dest, {href: url.href, target: '_blank', rel: 'noopener noreferrer'});
        } catch { return; }
      }
      parent.append(dest);
    }
    for (const child of node.childNodes) copy(child, dest);
  };
  for (const child of doc.body.firstChild.childNodes) copy(child, root);
}

const draftsKey = d => 'ms-moda-edit:' + d.id + ':' + d.revision;
function forget(d) {
  try { sessionStorage.removeItem(draftsKey(d)); } catch {}
}
function savedEdit(d) {
  try { return JSON.parse(sessionStorage.getItem(draftsKey(d)) || 'null'); } catch { return null; }
}

// The same labelled title/body controls serve both editors. Their server adapters,
 // validation limits and publication approvals stay separate.
export function createEditorialCopyFields({titleLimit=75,bodyLimit=1500,rows=8,bodyLabel='Совет',
  titleClass='ep-editor mp-title',bodyClass='ep-editor mp-advice',wrapClass='mp-edit'}={}){
  const title=el('input',{className:titleClass,maxLength:titleLimit});
  title.setAttribute('aria-label','Заголовок публикации');
  const body=el('textarea',{className:bodyClass,rows,maxLength:bodyLimit});
  body.setAttribute('aria-label',bodyLabel==='Совет'?'Текст совета':'Текст');
  const titleLabel=el('label',{className:'ep-hint'},'Заголовок',title);
  const bodyLabelNode=el('label',{className:'ep-hint'},bodyLabel,body);
  return {root:el('div',{className:wrapClass},titleLabel,bodyLabelNode),title,body};
}

export class PrivateModaPublisher {
  constructor({api, session, onDecision, groupPrices}) {
    Object.assign(this, {api, session, onDecision, groupPrices});
    this.busy = false; this.publishing = false; this.data = null; this.draft = null; this.request = 0;
    this.dialog = el('dialog', {className: 'editorial-publish-dialog moda-publish-dialog'});
    this.dialog.setAttribute('aria-label', 'Публикация подборки в Telegram');
    this.close = el('button', {type: 'button', className: 'ep-close', textContent: 'Закрыть',
      onclick: () => { if (!this.publishing) this.dialog.close(); }});
    this.message = el('p', {className: 'ep-message'});
    this.message.setAttribute('role', 'status');
    const fields = createEditorialCopyFields();
    this.titleInput=fields.title; this.adviceInput=fields.body; this.editor=fields.root;
    const changed = () => { this.dirty = true; this.data = null; this.paint(); this.say('Текст изменён. Обновите предпросмотр перед публикацией.'); this.remember(); };
    this.titleInput.oninput = changed; this.adviceInput.oninput = changed;
    this.update = el('button', {type: 'button', className: 'ep-update mp-refresh', textContent: 'Обновить предпросмотр',
      onclick: () => this.preview()});
    this.reset = el('button', {type: 'button', className: 'ep-update mp-reset', textContent: 'Вернуть исходный текст',
      onclick: () => { forget(this.draft); this.titleInput.value = ''; this.adviceInput.value = ''; this.dirty = false; this.preview(true); }});
    this.toggle = el('button', {type: 'button', className: 'ep-update mp-toggle', textContent: 'Редактировать текст',
      onclick: () => { this.editor.hidden = !this.editor.hidden; this.paint(); }});
    this.photos = el('p', {className: 'ep-hint mp-photos'});
    this.preview_ = el('div', {className: 'ep-part'});
    this.counter = el('p', {className: 'ep-hint mp-counter'});
    this.textOnly = el('input', {type: 'checkbox', className: 'mp-text-only', onchange: () => this.preview()});
    this.textOnlyLabel = el('label', {className: 'ep-hint mp-choice'}, this.textOnly, ' Опубликовать без фото');
    this.check = el('input', {type: 'checkbox', className: 'mp-check', onchange: () => this.paint()});
    this.checkLabel = el('label', {className: 'ep-hint mp-choice'}, this.check, ' Я проверил текст, цены и ссылки');
    this.confirm = el('button', {type: 'button', className: 'ep-confirm', textContent: 'Опубликовать в Telegram',
      onclick: () => this.publish()});
    this.dialog.append(this.close, el('h2', {textContent: 'Публикация в Telegram'}),
      el('p', {className: 'ep-hint', textContent: 'Канал Stambo.i · отправка только после вашего подтверждения'}),
      this.message, this.toggle, this.editor, this.update, this.reset, this.photos, this.preview_, this.counter,
      this.textOnlyLabel, this.checkLabel, this.confirm);
    this.dialog.addEventListener('cancel', e => { if (this.publishing) e.preventDefault(); });
    document.body.append(this.dialog);
  }
  say(text) { this.message.textContent = text; }
  remember() {
    try {
      sessionStorage.setItem(draftsKey(this.draft), JSON.stringify({title: this.titleInput.value, advice: this.adviceInput.value}));
    } catch {}
  }
  open(draft, {edit = false} = {}) {
    if (this.publishing) return;
    this.draft = draft; this.data = null; this.check.checked = false; this.textOnly.checked = false;
    const saved = savedEdit(draft);
    this.dirty = !!saved;
    this.titleInput.value = saved?.title || ''; this.adviceInput.value = saved?.advice || '';
    this.editor.hidden = !edit && !saved;
    this.preview_.replaceChildren(); this.photos.textContent = ''; this.counter.textContent = '';
    if (!this.dialog.open) this.dialog.showModal();
    return this.preview(!saved);
  }
  payload() {
    return this.dirty ? {title: this.titleInput.value, advice: this.adviceInput.value} : {};
  }
  async preview(original = false) {
    const draft = this.draft, request = ++this.request;
    this.busy = true; this.data = null; this.paint();
    this.say('Проверяю черновик, фото и права…');
    try {
      const data = await this.api({action: 'private_moda_preview', session: this.session, id: draft.id, revision: draft.revision,
        ...(original ? {} : this.payload()), ...(this.textOnly.checked ? {mode: 'text_only'} : {})});
      if (request !== this.request) return;
      this.data = data;
      if (original || !this.titleInput.value) { this.titleInput.value = data.title; this.adviceInput.value = data.advice; }
      this.render();
      this.onDecision?.(draft.id, data.status);
    } catch (e) {
      if (request === this.request) this.say(errorText(e));
    } finally {
      if (request === this.request) { this.busy = false; this.paint(); }
    }
  }
  render() {
    const d = this.data;
    this.preview_.replaceChildren();
    const copy = el('div', {className: 'ep-copy'});
    safeHtml(d.html, copy);
    this.groupPrices?.(copy);
    this.preview_.append(copy);
    this.counter.textContent = d.length + ' из ' + d.limit + ' знаков' + (d.too_long ? ' · слишком длинно' : '');
    if (d.mode === 'photos') {
      this.photos.textContent = 'Будут отправлены ' + d.photo_count + ' фото' + (d.separate_text
        ? '. Текст придёт отдельным сообщением после альбома.' : '. Текст будет в подписи к альбому.');
    } else {
      this.photos.textContent = 'Выбрана публикация без фото.';
    }
    if(d.price_dates)this.photos.textContent += ' '+d.price_dates;
    const status = STATUS_TEXT[d.status];
    if (!d.publication_enabled) this.say(ERRORS.private_moda_publication_disabled);
    else if (['published', 'publishing', 'uncertain', 'rejected'].includes(d.status)) this.say(status + '.');
    else if (d.status === 'failed') this.say(status + (d.error_code ? ': ' + (ERRORS[d.error_code] || d.error_code) : '') + ' Можно повторить.');
    else this.say(d.edited ? 'Предпросмотр с вашей правкой. Проверьте его перед отправкой.' : 'Предпросмотр того, что увидят подписчики.');
  }
  paint() {
    const d = this.data;
    this.textOnlyLabel.hidden = !d;
    this.update.disabled = this.busy || this.publishing;
    this.reset.hidden = this.editor.hidden;
    this.update.hidden = this.editor.hidden;
    this.toggle.hidden = this.publishing;
    this.toggle.textContent = this.editor.hidden ? 'Редактировать текст' : 'Скрыть редактор';
    this.titleInput.disabled = this.adviceInput.disabled = this.publishing;
    this.check.disabled = !d || this.publishing;
    this.confirm.textContent = d?.mode === 'text_only' ? 'Опубликовать в Telegram без фото' : 'Опубликовать в Telegram';
    this.confirm.disabled = this.busy || this.publishing || !d || !this.check.checked || d.too_long ||
      !d.publication_enabled || ['published', 'publishing', 'uncertain', 'rejected'].includes(d.status);
    this.close.disabled = this.publishing;
  }
  async publish() {
    const d = this.data, draft = this.draft;
    if (this.confirm.disabled || !d) return;
    this.publishing = true; this.paint();
    this.say('Отправляю в Telegram…');
    try {
      const result = await this.api({action: 'private_moda_publish', session: this.session, id: draft.id, revision: d.revision,
        title: d.title, advice: d.advice, mode: d.mode, confirm: d.confirm});
      d.status = 'published';
      forget(draft);
      this.say('Опубликовано в Telegram.');
      this.message.append(el('br'), el('a', {href: result.url, target: '_blank', rel: 'noopener noreferrer', textContent: 'Открыть пост ↗'}));
      this.onDecision?.(draft.id, 'published');
    } catch (e) {
      const blocked = ['delivery_unconfirmed', 'already_published', 'already_processing'].includes(e.message) || e.name === 'TimeoutError';
      d.status = blocked ? (e.message === 'already_published' ? 'published' : 'uncertain') : e.message.startsWith('telegram_') ? 'failed' : d.status;
      this.say(errorText(e));
      this.onDecision?.(draft.id, d.status);
    } finally {
      this.publishing = false; this.check.checked = false; this.paint();
    }
  }
}
