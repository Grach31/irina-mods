// Logout while the owner-only history is still loading must cancel the session,
// clear the private cache and never insert a late private card into the DOM.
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
      private: true}], privatePreview: true, revision: 'a'.repeat(64)};

  let resolveLoad = null, closed = 0, released = 0, loads = 0;
  window.__privateHistory = {
    createPrivateHistoryReader() {
      return {
        load() {
          loads++;
          return new Promise(resolve => { resolveLoad = resolve; });
        },
        async photo() {
          return {url: 'blob:private-photo', release() { released++; }};
        },
        close() { closed++; }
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
  inline = inline.replace("import('./private-history.mjs?v=20261207-delivered')",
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
  await settle(() => loads === 1 && resolveLoad, 'private history load');

  get('openSettings').click();
  get('settingsLogout').click();
  await settle(() => closed === 1, 'session close');
  await settle(() => get('pwaGate').classList.contains('hidden') === false, 'login gate');

  const items = get('historyItems');
  assert.equal(items.querySelectorAll('[data-material-id]').length, 0, 'private card removed from DOM');
  assert.equal(items.textContent.includes('Приватная карточка'), false, 'private title removed');

  resolveLoad([history]);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(closed, 1, 'reader closed once');
  assert.equal(released, 0, 'no photo lease for the old session');
  assert.equal(items.querySelectorAll('[data-material-id]').length, 0, 'late result is not rendered');
  assert.equal(items.textContent.includes('Приватная карточка'), false, 'late title is not rendered');

  console.log('PASS: logout during history load cancels the reader and drops late private results');
  window.happyDOM.abort();
})().catch(error => { console.error(error); process.exit(1); });
