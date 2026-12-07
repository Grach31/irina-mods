// The owner history card must show the archive license together with the source
// and credit; the public catalog and Telegram actions stay untouched.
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

  const history = {id: 'private-history', title: 'Приватная карточка', year: 1925,
    period: '7-й округ Парижа', description: 'Описание', then: 'Тогда', now: 'Сейчас',
    category: 'Модные показы', source_url: 'https://museum.example/item',
    photos: [{url: 'blob:private-photo', caption: 'Архивное фото', credit: 'Musée Carnavalet',
      source_url: 'https://museum.example/item', license: 'https://creativecommons.org/publicdomain/zero/1.0/',
      private: true}], privatePreview: true, revision: 'b'.repeat(64)};
  window.__privateHistory = {
    createPrivateHistoryReader() {
      return {
        async load() { return [history,{...history,id:'without-rights',rights_verified:false,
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
      if (body.action === 'session_exchange') return {ok: true, status: 200,
        json: async () => ({token: 'a'.repeat(64), can_moderate: true})};
      return {ok: true, status: 200, json: async () => ({ok: true})};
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
  await settle(() => get('historyItems').querySelector('[data-material-id="private-history"]'), 'private history card');
  const card = get('historyItems').querySelector('[data-material-id="private-history"]');
  const links = [...card.querySelectorAll('figure a')].map(link => link.textContent);
  assert(links.includes('Источник: Musée Carnavalet'), 'source and credit are shown');
  assert(links.includes('Лицензия: CC0 1.0'), 'archive license is shown');
  assert.equal(card.querySelector('.ep-open'), null, 'no Telegram action on a private card');
  assert.equal(card.textContent.includes('Приватный черновик'), true, 'private marker is shown');
  const other=get('historyItems').querySelector('[data-material-id="without-rights"]');
  assert.equal(other.querySelector('figure a').textContent,'Источник фотографии');
  assert.ok(other.textContent.includes('Права не подтверждены'));
  assert.ok(!other.textContent.includes('Лицензия:')&&!other.textContent.includes('undefined'));

  console.log('PASS: private history card shows source, credit and license without Telegram actions');
  window.happyDOM.abort();
})().catch(error => { console.error(error); process.exit(1); });
