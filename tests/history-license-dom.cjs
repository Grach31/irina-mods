// The owner history card shows its archive attribution and uses the shared
// Telegram preview. Publication stays blocked when the server refuses rights.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

(async () => {
  let Window;
  try {
    ({Window} = await import(process.env.HAPPY_DOM_PATH || 'happy-dom'));
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') {
      console.log('SKIP: happy-dom is not installed in this environment');
      return;
    }
    throw error;
  }
  const root = path.join(__dirname, '..');
  const window = new Window({url: 'https://grach31.github.io/irina-mods/',
    settings: {disableJavaScriptFileLoading: true, disableCSSFileLoading: true}});
  const doc = window.document;
  const html = fs.readFileSync(path.join(root, 'miniapp/index.html'), 'utf8');
  let inline = [...html.matchAll(/<script(?: [^>]*)?>(.*?)<\/script>/gs)].map(x => x[1]).find(x => x.trim());
  doc.write(html.replace(/<script[^>]*>[\s\S]*?<\/script>/g, ''));

  const {buildEditorial} = require(path.join(root, 'supabase/functions/myspace-publish/editorial.ts'));
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/history/history-manifest.json')));
  const history = {...manifest, privatePreview: true, revision: 'b'.repeat(64),
    privateOriginal: {hash: manifest.original_sha256}};
  const post = buildEditorial('history', {...manifest, photos: [{...manifest.photos[0],
    url: 'https://myspace.invalid/history/' + manifest.original_sha256 + '.jpg'}]});
  const requests = [];
  let published = false;
  const ok = data => ({ok: true, status: 200, json: async () => data});
  window.HTMLImageElement.prototype.decode = async function () {
    assert.equal(this.src, 'blob:private-photo');
  };
  window.__privateHistory = {
    createPrivateHistoryReader() {
      return {
        async load() { return [history,{...history,id:'without-rights',rights_verified:false,license:null,credit:null,
          photos:[{url:'blob:private-photo',caption:'Кадр',source_url:'https://museum.example/other'}]}]; },
        async photo() { return {url: 'blob:private-photo', release() {}}; },
        close() {}
      };
    }
  };
  window.__createClient = () => ({
    auth: {
      getSession: async () => ({data: {session: {access_token: 'eyJ.test.token',
        user: {id: '9983fe8e-9a69-4ed5-b8ec-f8e056c2f280'}}}}),
      signOut: async () => ({error: null}),
      onAuthStateChange: () => ({data: {subscription: {unsubscribe() {}}}})
    }
  });
  window.fetch = async (url, options = {}) => {
    url = String(url);
    if (url.includes('/functions/')) {
      const body = JSON.parse(options.body || '{}');
      if (body.action === 'session_exchange') return ok({token: 'a'.repeat(64), can_moderate: true});
      requests.push(body);
      if (body.action === 'editorial_list') return ok({items: published ?
        [{space: 'history', source_id: history.id, status: 'published', message_ids: [501]}] : []});
      if (body.action === 'editorial_preview') {
        assert.equal(body.history_revision, history.revision);
        if (body.id === 'without-rights') return {ok: false, status: 409,
          json: async () => ({error: 'history_public_rights_required'})};
        return ok({...post, history_revision: history.revision, revision: 'c'.repeat(64), status: 'draft', message_ids: []});
      }
      if (body.action === 'editorial_publish') {
        assert.equal(body.history_revision, history.revision);
        assert.equal(body.revision, 'c'.repeat(64));
        published = true;
        return ok({status: 'published', message_ids: [501], url: 'https://t.me/stamboi/501'});
      }
      return ok({ok: true});
    }
    const name = url.split('?')[0].split('/').at(-1);
    const data = JSON.parse(fs.readFileSync(path.join(root, 'miniapp', name), 'utf8'));
    return {ok: true, status: 200, json: async () => data};
  };
  window.supabase = {createClient: window.__createClient};
  window.localStorage.setItem('myspace.auth.v1', 'fixture');
  inline = inline.replace("import('./private-history.mjs?v=20261204-history')",
    'Promise.resolve(window.__privateHistory)');
  window.eval(fs.readFileSync(path.join(root, 'miniapp/network.js'), 'utf8'));
  for (const name of ['notifications.js', 'gestures.js', 'editorial-publish.js']) {
    window.eval(fs.readFileSync(path.join(root, 'miniapp', name), 'utf8'));
  }
  window.eval(inline);

  const settle = async (check, label) => {
    for (let i = 0; i < 300; i++) {
      if (check()) return;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw Error('Timed out: ' + label);
  };
  const get = id => doc.getElementById(id);
  await settle(() => get('pwaBoot').classList.contains('hidden'), 'boot');
  get('openHistory').click();
  const cardSelector = '[data-material-id="' + history.id + '"]';
  await settle(() => get('historyItems').querySelector(cardSelector), 'private history card');
  const card = get('historyItems').querySelector(cardSelector);
  const links = [...card.querySelectorAll('figure a')].map(link => link.textContent);
  assert(links.includes('Источник: ' + manifest.photos[0].credit), 'source and credit are shown');
  assert(links.includes('Лицензия: CC0 1.0'), 'archive license is shown');
  assert.equal(card.textContent.includes('Приватный черновик'), true, 'private marker is shown');
  const dialog = doc.querySelector('.editorial-publish-dialog');
  const confirm = dialog.querySelector('.ep-confirm');
  const sends = () => requests.filter(body => body.action === 'editorial_publish').length;
  assert.equal(card.querySelector('.ep-open').textContent, 'Опубликовать в Telegram');
  card.querySelector('.ep-open').click();
  await settle(() => dialog.open && !confirm.disabled, 'confirmable original preview');
  assert.equal(dialog.querySelector('img').src, 'blob:private-photo');
  assert.ok(dialog.textContent.includes(manifest.then) && dialog.textContent.includes(manifest.now));
  assert.equal(sends(), 0);
  confirm.click();
  confirm.click();
  await settle(() => card.querySelector('.ep-actions a'), 'published link');
  assert.equal(sends(), 1);
  assert.equal(card.querySelector('.ep-actions a').href, 'https://t.me/stamboi/501');
  dialog.querySelector('.ep-close').click();

  const other=get('historyItems').querySelector('[data-material-id="without-rights"]');
  assert.equal(other.querySelector('figure a').textContent,'Источник фотографии');
  assert.ok(other.textContent.includes('Права не подтверждены'));
  assert.ok(!other.textContent.includes('Лицензия:')&&!other.textContent.includes('undefined'));
  other.querySelector('.ep-open').click();
  await settle(() => dialog.textContent.includes('Нужны подтверждённые права на публичное использование фотографии'), 'blocked rights');
  assert.equal(confirm.disabled, true);
  confirm.click();
  assert.equal(sends(), 1);

  console.log('PASS: owner history publication preview, explicit confirmation, post link and rights refusal');
  window.happyDOM.abort();
})().catch(error => { console.error(error); process.exit(1); });
