// The owner can preview and confirm a delivered CC BY-SA Time Machine card.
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
  manifest.license = manifest.photos[0].license = 'https://creativecommons.org/licenses/by-sa/4.0/';
  manifest.rights_verified = false;
  const history = {...manifest, privatePreview: true, revision: 'b'.repeat(64),
    privateOriginal: {hash: manifest.original_sha256}};
  const missing = {...history,id:'missing-photo',revision:'d'.repeat(64),
    photos:[{url:'https://example.invalid/unverified.jpg'}]};
  const post = buildEditorial('history', {...manifest, history_revision: history.revision, sources: [], photos: [{...manifest.photos[0],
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
        async load() { return [missing,history]; },
        async photo(row) {
          if(row===missing)throw Error('Private object unavailable');
          return {url: 'blob:private-photo', release() {}};
        },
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
      if(body.action==='editorial_reject'){
        assert.equal(body.confirm,true);
        assert.equal(body.id,missing.id);
        assert.equal(body.history_revision,missing.revision);
        return ok({status:'rejected'});
      }
      if (body.action === 'editorial_list') return ok({items: published ?
        [{space: 'history', source_id: history.id, status: 'published', message_ids: [501]}] : []});
      if (body.action === 'editorial_preview') {
        assert.equal(body.history_revision, history.revision);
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
  inline = inline.replace("import('./private-history.mjs?v=20261217-rejection')",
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
  const unavailable=get('historyItems').querySelector('[data-material-id="missing-photo"]');
  assert(unavailable && !unavailable.querySelector('img'));
  window.confirm=()=>true;
  unavailable.querySelector('.ep-reject').click();
  await settle(()=>unavailable.querySelector('.ep-open').textContent==='Отклонено','reject without photo');
  assert.equal(requests.filter(r=>r.action==='editorial_reject').length,1);
  assert.equal(requests.filter(r=>['editorial_preview','editorial_publish'].includes(r.action)).length,0);
  assert(unavailable.querySelector('.ep-open').disabled);
  console.log('PASS: missing private JPEG, no fallback, reject bound to revision, adjacent card retained');
  const links = [...card.querySelectorAll('figure a')].map(link => link.textContent);
  assert(links.includes('Источник: ' + manifest.photos[0].credit), 'source and credit are shown');
  assert(links.includes('Лицензия: CC BY-SA 4.0'), 'archive license is shown');
  assert.equal(card.textContent.includes('Приватный черновик'), true, 'private marker is shown');
  const dialog = doc.querySelector('.editorial-publish-dialog');
  const confirm = dialog.querySelector('.ep-confirm');
  const sends = () => requests.filter(body => body.action === 'editorial_publish').length;
  assert.equal(card.querySelector('.ep-open').textContent, 'Опубликовать в Telegram');
  card.querySelector('.ep-open').click();
  await settle(() => dialog.open && !confirm.disabled, 'confirmable original preview');
  assert.equal(dialog.querySelector('img').src, 'blob:private-photo');
  assert(dialog.querySelector('a[href="'+manifest.license+'"]'));
  assert.ok(dialog.textContent.includes(manifest.then) && dialog.textContent.includes(manifest.now));
  assert.equal(sends(), 0);
  confirm.click();
  confirm.click();
  await settle(() => card.querySelector('.ep-actions a'), 'published link');
  assert.equal(sends(), 1);
  assert.equal(card.querySelector('.ep-actions a').href, 'https://t.me/stamboi/501');
  console.log('PASS: CC BY-SA Time Machine preview, explicit confirmation and post link');
  window.happyDOM.abort();
})().catch(error => { console.error(error); process.exit(1); });
