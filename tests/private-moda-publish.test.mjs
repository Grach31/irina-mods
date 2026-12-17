// Manual Telegram publication of private Moda drafts, exercised against a test transport.
// No request leaves the process: Storage, the database and Telegram are in-memory fakes.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {handlePrivateModa, money, compose, validManifest} from '../supabase/functions/myspace-publish/private-moda.ts';
import feeds from './moda-feed-fixtures.cjs';
import {validateManifest} from '../miniapp/private-moda.mjs';
import {visibleCaption} from '../supabase/functions/myspace-publish/core.ts';

const sha = value => createHash('sha256').update(value).digest('hex');
const jpeg = n => Buffer.concat([Buffer.from([255, 216, 255, 224]), Buffer.alloc(200, n)]);
// Python html.escape, as the Control Center publisher writes manifest text.
const pyEscape = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
const CATEGORY_TITLES = {clothing: 'Брюки и платье в паре', bags: 'Сумка к рубашке', shoes: 'Лоферы к джинсам',
  jewelry: 'Серьги к открытой шее', accessories: 'Ремень к рубашке'};

function draft({category = 'clothing', advice = 'Наденьте брюки с жакетом и лоферами для встречи, а в выходной смените обувь на кеды.',
  items: custom, textOverride} = {}) {
  const photos = [0, 1, 2, 3].map(n => jpeg(n + category.length));
  const keys = photos.map(sha);
  const items = custom || [
    {name: "Брюки свободного кроя O'Neil", shop: 'ZARINA', price: 3599, url: 'https://zarina.ru/catalog/product/zr1/'},
    {name: 'Платье Кендалл', shop: 'GATE31', price: 9990, url: 'https://www.gate31.ru/product/platie-kendall'},
    {name: 'Платье миди & корсет', shop: 'ZARINA', price: 5999.5, url: 'https://zarina.ru/catalog/product/zr2/?a=1&b=2'},
  ];
  items.forEach((item, i) => { item.photo_sha256 = keys[i + 1]; });
  const total = items.reduce((s, i) => s + i.price, 0);
  const lines = items.map(i => `• <a href="${pyEscape(i.url)}">${pyEscape(i.name)} — ${pyEscape(i.shop)}</a> — ${money(i.price)}`);
  const title = CATEGORY_TITLES[category];
  const text = textOverride || [`<b>${pyEscape(title)}</b>`, '', pyEscape(advice), '', ...lines, '', `<b>Итого ${money(total)}</b>`].join('\n');
  const id = '2026-11-29-gcc-' + sha(category + advice).slice(0, 48);
  const manifest = {id, schema_version: 1, mode: 'private_preview', publication_allowed: false, rights_verified: false,
    category, title, cover_sha256: keys[0], source_archive_sha256: 'a'.repeat(64), text, items};
  const raw = JSON.stringify(manifest);
  return {id, raw, revision: sha(raw), manifest, photos: new Map(keys.map((k, i) => [k, photos[i]]))};
}

function harness(d, {enabled = true, telegram = 'ok', token = 'TEST:TOKEN', finishFails = false} = {}) {
  const state = {status: null, attempt: null, ids: [], sends: [], claims: 0, finishes: []};
  const json = (body, status = 200) => new Response(JSON.stringify(body), {status});
  const ctx = {
    enabled, today: () => '2026-11-29', hash: async v => sha(v),
    credentials: async () => ({token, channel: '@stamboi'}),
    object: async path => {
      if (path === 'drafts/' + d.id + '/manifest.json') return new Response(d.raw);
      const key = path.split('/').pop().replace('.jpg', '');
      return d.photos.has(key) ? new Response(d.photos.get(key)) : new Response('', {status: 404});
    },
    db: async path => {
      if (path.startsWith('myspace_publications?')) return state.status ? [{status: state.status, telegram_message_ids: state.ids, error_code: null}] : [];
      throw Error('unexpected db ' + path);
    },
    rpc: async (name, p) => {
      if (name === 'ms_publication_decide') {
        // Mirrors supabase/editorial/pipeline.sql.
        if (['published', 'publishing', 'uncertain'].includes(state.status)) {
          return {error: {published: 'already_published', publishing: 'already_processing', uncertain: 'delivery_unconfirmed'}[state.status]};
        }
        if (state.status === 'rejected' && p.p_action !== 'reject') return {error: 'rejected'};
        if (p.p_action === 'reject') { state.status = 'rejected'; return {ok: true, status: 'rejected'}; }
        if (p.p_action === 'claim') { state.claims++; state.status = 'publishing'; state.attempt = 'attempt-' + state.claims; return {ok: true, attempt_id: state.attempt}; }
      }
      if (name === 'ms_publication_finish') {
        state.finishes.push(p.p_status);
        if (finishFails && p.p_status === 'published') throw Error('db down');
        if (p.p_attempt !== state.attempt) return false;
        state.status = p.p_status; state.ids = p.p_ids || [];
        return true;
      }
      throw Error('unexpected rpc ' + name);
    },
    telegram: async (url, init) => {
      const method = url.split('/').pop();
      state.sends.push({url, method, form: init.body});
      if (telegram === 'network') throw Error('connection reset');
      if (telegram === 'forbidden') return json({ok: false, error_code: 403, description: 'Forbidden: bot is not a member of the channel chat'}, 403);
      if (telegram === 'bad_photo') return json({ok: false, error_code: 400, description: 'Bad Request: PHOTO_INVALID_DIMENSIONS for ' + url}, 400);
      const count = method === 'sendMediaGroup' ? JSON.parse(init.body.get('media')).length : 1;
      const result = Array.from({length: count}, (_, i) => ({message_id: 500 + i}));
      return json({ok: true, result: method === 'sendMediaGroup' ? result : result[0]});
    },
  };
  const call = async payload => {
    const r = await handlePrivateModa({id: d.id, revision: d.revision, ...payload}, ctx, '880098519');
    return {...r.body, http: r.status};
  };
  return {ctx, state, call,
    preview: (extra = {}) => call({action: 'private_moda_preview', ...extra}),
    async publish(extra = {}) {
      const p = await call({action: 'private_moda_preview', ...extra});
      return call({action: 'private_moda_publish', title: p.title, advice: p.advice, mode: p.mode, confirm: p.confirm, ...extra});
    }};
}

test('preview rebuilds the approved layout from checked item data', async () => {
  const d = draft();
  const p = await harness(d).preview();
  assert.equal(p.http, 200);
  assert.equal(p.title, 'Брюки и платье в паре');
  const lines = p.html.split('\n');
  assert.equal(lines[0], '<b>Брюки и платье в паре</b>');
  assert.equal(lines[1], '');
  assert.match(lines[2], /^Наденьте брюки/);
  assert.equal(lines[4], '• <a href="https://zarina.ru/catalog/product/zr1/">Брюки свободного кроя O&#39;Neil</a> — ZARINA — 3 599 ₽');
  assert.equal(lines[6], '• <a href="https://zarina.ru/catalog/product/zr2/?a=1&amp;b=2">Платье миди &amp; корсет</a> — ZARINA — 5 999,50 ₽');
  assert.equal(lines.at(-1), '<b>Итого: 19 588,50 ₽</b>');
  assert.equal(visibleCaption(p.html), visibleCaption(d.manifest.text).replace('Итого ', 'Итого: ').replace('&#x27;', "'"));
  assert.equal(p.http, 200);
  assert.equal(p.edited, false);
});

test('by default the preview sends the cover and item photos without any rights lookup', async () => {
  const d = draft();
  // The harness database throws on any table other than myspace_publications.
  const p = await harness(d).preview();
  assert.equal(p.http, 200);
  assert.equal(p.mode, 'photos');
  assert.equal(p.photo_count, 4);
  assert.equal(p.limit, 4096);
  assert.equal('unverified' in p || 'photos_allowed' in p, false);
});

test('photo publication sends verified cover and item bytes with the caption on the first photo', async () => {
  const d = draft();
  const h = harness(d);
  const preview = await h.preview();
  const r = await h.publish();
  assert.equal(r.http, 200);
  assert.deepEqual(r.message_ids, [500, 501, 502, 503]);
  assert.equal(r.url, 'https://t.me/stamboi/500');
  const [send] = h.state.sends;
  assert.equal(send.method, 'sendMediaGroup');
  assert.equal(send.url, 'https://api.telegram.org/botTEST:TOKEN/sendMediaGroup');
  assert.equal(send.form.get('chat_id'), '@stamboi');
  const media = JSON.parse(send.form.get('media'));
  assert.equal(media.length, 4);
  assert.equal(media[0].caption, preview.html);
  assert.equal(media[0].parse_mode, 'HTML');
  assert(media.slice(1).every(x => !x.caption));
  const order = [d.manifest.cover_sha256, ...d.manifest.items.map(i => i.photo_sha256)];
  for (const [i, entry] of media.entries()) {
    const file = send.form.get(entry.media.replace('attach://', ''));
    assert.equal(sha(Buffer.from(await file.arrayBuffer())), order[i]);
  }
  assert.equal(h.state.status, 'published');
});

test('text publication disables link previews and never attaches photos', async () => {
  const d = draft();
  const h = harness(d);
  const preview = await h.preview({mode: 'text_only'});
  const r = await h.publish({mode: 'text_only'});
  assert.equal(r.http, 200);
  assert.equal(r.mode, 'text_only');
  const [send] = h.state.sends;
  assert.equal(send.method, 'sendMessage');
  assert.equal(send.form.get('text'), preview.html);
  assert.equal(send.form.get('link_preview_options'), '{"is_disabled":true}');
  assert.equal([...send.form.keys()].some(k => k.startsWith('photo')), false);
});

test('a published draft cannot be sent twice and shows its status', async () => {
  const d = draft();
  const h = harness(d);
  await h.publish();
  const again = await h.publish();
  assert.equal(again.http, 409);
  assert.equal(again.error, 'already_published');
  assert.equal(h.state.sends.length, 1);
  const p = await h.preview();
  assert.equal(p.http, 200);
  assert.equal(p.http, 200);
  assert.deepEqual(p.message_ids, [500, 501, 502, 503]);
});

test('publication stays off until the owner enables it', async () => {
  const d = draft();
  const h = harness(d, {enabled: false});
  const p = await h.preview();
  assert.equal(p.publication_enabled, false);
  const r = await h.publish();
  assert.equal(r.http, 403);
  assert.equal(r.error, 'private_moda_publication_disabled');
  assert.equal(h.state.sends.length + h.state.claims, 0);
});

test('confirmation is bound to the exact text and photo mode', async () => {
  const d = draft();
  const h = harness(d);
  const p = await h.preview();
  let r = await h.call({action: 'private_moda_publish', title: p.title, advice: p.advice, mode: 'text_only', confirm: p.confirm});
  assert.equal(r.error, 'editorial_changed');
  r = await h.call({action: 'private_moda_publish', title: p.title, advice: p.advice, mode: 'album', confirm: p.confirm});
  assert.equal(r.error, 'confirmation_required');
  r = await h.call({action: 'private_moda_publish', title: p.title, advice: p.advice + ' Добавьте ремень.', mode: p.mode, confirm: p.confirm});
  assert.equal(r.error, 'editorial_changed');
  r = await h.call({action: 'private_moda_publish', title: p.title, advice: p.advice, mode: p.mode});
  assert.equal(r.error, 'confirmation_required');
  assert.equal(h.state.sends.length + h.state.claims, 0);
});

test('the owner may choose the text version instead of photos', async () => {
  const d = draft();
  const h = harness(d);
  const r = await h.publish({mode: 'text_only'});
  assert.equal(r.http, 200);
  assert.equal(h.state.sends[0].method, 'sendMessage');
});

test('edited title and advice are escaped, prices and links stay from the manifest', async () => {
  const d = draft();
  const h = harness(d);
  const edit = {title: 'Платье <b>и</b> брюки', advice: 'Наденьте платье с жакетом <a href="https://evil.test">здесь</a> и лоферами.\n\nНа прогулку возьмите кеды.'};
  const p = await h.preview({...edit, mode: 'text_only'});
  assert.equal(p.edited, true);
  assert.equal(p.html.split('\n')[0], '<b>Платье &lt;b&gt;и&lt;/b&gt; брюки</b>');
  assert(!p.html.includes('evil.test"'));
  assert.equal(p.advice.split('\n').length, 2);
  assert.equal([...p.html.matchAll(/<a href/g)].length, 3);
  const r = await h.publish({...edit, mode: 'text_only'});
  assert.equal(r.http, 200);
  assert.equal(h.state.sends[0].form.get('text'), p.html);
});

test('invalid edits are refused before anything is claimed', async () => {
  const d = draft();
  const h = harness(d);
  for (const edit of [{title: 'x'}, {title: 'a'.repeat(76)}, {advice: 'коротко'}, {advice: 'a'.repeat(1501)},
    {advice: 'Наденьте жакет с брюками и лоферами\u0007 для встречи.'}, {title: 42}]) {
    const r = await h.preview(edit);
    assert.equal(r.error, 'editorial_text_invalid', JSON.stringify(edit));
  }
  assert.equal(h.state.claims, 0);
});

test('long captions are sent once after the confirmed album', async () => {
  const d = draft();
  const h = harness(d);
  const advice = Array.from({length: 8}, () => 'Наденьте брюки с жакетом и лоферами для встречи, а в выходной смените обувь. Возьмите кеды и джемпер на прогулку.').join('\n');
  const p = await h.preview({advice});
  assert.equal(p.too_long, false);
  assert.equal(p.separate_text,true);
  assert.equal(p.limit, 4096);
  const r = await h.publish({advice});
  assert.equal(r.http,200);
  assert.deepEqual(h.state.sends.map(x=>x.method),['sendMediaGroup','sendMessage']);
  assert.deepEqual(h.state.finishes,['uncertain','published']);
  assert(!JSON.parse(h.state.sends[0].form.get('media')).some(p=>p.caption));
  assert.equal(h.state.sends[1].form.get('text'),p.html);
  const text = await h.preview({advice, mode: 'text_only'});
  assert.equal(text.too_long, false);
  assert.equal(h.state.sends.length, 2);
});

test('changed manifests, tampered product lines and tampered photos are refused', async () => {
  const d = draft();
  let r = await harness(d).call({action: 'private_moda_preview', revision: 'b'.repeat(64)});
  assert.equal(r.error, 'draft_changed');
  const tampered = draft({textOverride: draft().manifest.text.replace('3 599 ₽', '1 599 ₽')});
  r = await harness(tampered).preview();
  assert.equal(r.error, 'draft_held_or_invalid');
  const swapped = draft({textOverride: draft().manifest.text.replace('https://www.gate31.ru/product/platie-kendall', 'https://evil.test/x')});
  r = await harness(swapped).preview();
  assert.equal(r.error, 'draft_held_or_invalid');
  const bad = draft();
  const h = harness(bad);
  bad.photos.set(bad.manifest.items[1].photo_sha256, jpeg(99));
  r = await h.publish();
  assert.equal(r.error, 'draft_changed');
  assert.equal(h.state.claims + h.state.sends.length, 0);
});

test('a definite Telegram refusal is reported and may be retried after a fix', async () => {
  const d = draft();
  const h = harness(d, {telegram: 'forbidden'});
  const r = await h.publish();
  assert.equal(r.http, 502);
  assert.equal(r.error, 'telegram_bot_not_allowed');
  assert.match(r.description, /not a member/);
  assert.equal(h.state.status, 'failed');
  const photo = harness(d, {telegram: 'bad_photo'});
  const p = await photo.publish();
  assert.equal(p.error, 'telegram_media_invalid');
  assert(!p.description.includes('TEST:TOKEN') && !p.description.includes('https://'));
  h.ctx.telegram = harness(d).ctx.telegram;
  assert.equal((await h.publish()).http, 200);
});

test('an unconfirmed delivery blocks every retry', async () => {
  const d = draft();
  const h = harness(d, {telegram: 'network'});
  const r = await h.publish();
  assert.equal(r.error, 'delivery_unconfirmed');
  assert.equal(h.state.status, 'uncertain');
  const again = await h.publish();
  assert.equal(again.error, 'delivery_unconfirmed');
  assert.equal(h.state.sends.length, 1);
  const stored = harness(d, {finishFails: true});
  const lost = await stored.publish();
  assert.equal(lost.http, 503);
  assert.equal(stored.state.status, 'uncertain');
  assert.equal(stored.state.sends.length, 1);
});

test('reject removes the draft from the queue and blocks publication', async () => {
  const d = draft();
  const h = harness(d);
  const r = await h.call({action: 'private_moda_reject'});
  assert.equal(r.http, 200);
  assert.equal(h.state.status, 'rejected');
  const p = await h.publish();
  assert.equal(p.error, 'rejected');
  assert.equal(h.state.sends.length, 0);
  assert.equal((await h.call({action: 'private_moda_reject', revision: 'c'.repeat(64)})).error, 'draft_changed');
});

function feedDraft(key, mutate = () => {}) {
  const d = draft();
  const id = '2026-11-29-gcc-' + sha(key).slice(0, 48);
  const manifest = feeds.feedCard(key, id, [...d.photos.keys()]);
  mutate(manifest);
  const raw = JSON.stringify(manifest);
  return {...d, id, manifest, raw, revision: sha(raw)};
}

const catalogWarning = 'Текущие цены и наличие не проверялись.';
const catalogNotice = 'Цены по каталогу (№ 1, 3 — 01.01.2024 00:00 UTC · № 2 — 20.05.2025 12:04 UTC). ' + catalogWarning;
const replacement = 'Сравните посадку оправы и длину дужек перед выбором.';

function catalogDraft(mutate = () => {}) {
  return feedDraft('mixed', m => {
    m.items.forEach((item, index) => {
      item.price_source = {kind:'catalog', sha256:sha(index === 1 ? 'second' : 'first'),
        generated:index === 1 ? 1747742640 : 1704067200, live:false};
    });
    m.text = m.text.replace('\n\n•', '\n\n' + catalogNotice + '\n\n•');
    mutate(m);
  });
}

for (const mode of ['photos', 'text_only']) {
  test('catalog dates survive owner edits and exact confirmation in ' + mode, async () => {
    const d = catalogDraft(), h = harness(d);
    const original = await h.preview({mode});
    assert.equal(original.price_dates+' '+catalogWarning,catalogNotice);
    const renamed = await h.preview({mode, title:'Оправа для офиса'});
    assert.equal(renamed.html, original.html.replace(original.title, renamed.title));
    const edited = await h.preview({mode, advice:replacement});
    assert.equal(edited.price_dates,original.price_dates);
    assert(!edited.html.includes(catalogWarning));
    assert.equal(edited.advice, replacement);
    assert(!original.advice.includes(catalogWarning));
    assert.equal(edited.html.slice(edited.html.indexOf('•')), original.html.slice(original.html.indexOf('•')));
    assert(!edited.html.includes('Итого'));
    const request = {action:'private_moda_publish', mode, title:edited.title, advice:edited.advice};
    assert.equal((await h.call({...request, confirm:original.confirm})).error, 'editorial_changed');
    assert.equal(h.state.claims, 0);
    assert.equal((await h.call({...request, confirm:edited.confirm})).http, 200);
    const form = h.state.sends[0].form;
    assert.equal(mode === 'photos' ? JSON.parse(form.get('media'))[0].caption : form.get('text'), edited.html);
    assert.equal((await h.call({...request, confirm:edited.confirm})).error, 'already_published');
    assert.equal(h.state.sends.length, 1);
  });
}

test('only the verified source determines the notice, including after deliberate deletion', async () => {
  const d = catalogDraft(), h = harness(d);
  const p = await h.preview();
  const oldAdvice = p.advice + '\n\n' + catalogNotice;
  for (const advice of [oldAdvice, oldAdvice.replace(catalogNotice, ''), oldAdvice.replace(catalogWarning, ''),
    oldAdvice + '\n\n' + catalogNotice, p.advice + '\n\n' + catalogWarning]) {
    const edited = await h.preview({advice, price_source:null, notice:''});
    assert.equal(edited.html, p.html);
    assert.equal(edited.confirm, p.confirm);
  }
  const missing = catalogDraft(m => { m.text = m.text.replace(catalogNotice + '\n\n', ''); });
  assert.equal((await harness(missing).preview()).html, p.html);
  const duplicate = catalogDraft(m => { m.text = m.text.replace(catalogNotice, catalogNotice + '\n\n' + catalogNotice); });
  assert.equal((await harness(duplicate).preview()).html, p.html);
  assert.equal((await h.preview({advice:oldAdvice.replace('2024', '2022')})).error, 'editorial_text_invalid');
  assert.equal((await h.preview({title:catalogWarning})).error, 'editorial_text_invalid');
});

test('only catalog positions appear, grouped by UTC minute with no age limit', async () => {
  const d = catalogDraft(m => {
    delete m.items[1].price_source;
    m.items[2].price_source = {...m.items[0].price_source, generated:1704067259, sha256:sha('another')};
    m.text = m.text.replace(catalogNotice + '\n\n', '');
  });
  const p = await harness(d).preview();
  assert(p.price_dates==='Цены по каталогу (№ 1, 3 — 01.01.2024 00:00 UTC).');
  const legacy = feedDraft('mixed');
  assert.equal((await harness(legacy).preview()).html,p.html);
});

test('short original GCC advice still confirms, new short advice remains invalid', async () => {
  const d = catalogDraft(m => {
    m.text = m.text.slice(0, m.text.indexOf('\n\n')) + '\n\nФорма &amp; фактура.\n\n' + m.text.slice(m.text.indexOf(catalogNotice));
  });
  const h = harness(d);
  assert.equal((await h.preview({advice:'Иной текст.'})).error, 'editorial_text_invalid');
  assert.equal((await h.publish({mode:'text_only'})).http, 200);
  assert(h.state.sends[0].form.get('text').includes('Форма &amp; фактура.'));
});

test('malformed or contradictory provenance blocks preview and publication before claim', async () => {
  const source = catalogDraft().manifest.items[1].price_source;
  const invalid = [null, [], 'catalog', {}, ...[
    {kind:'web'}, {live:true}, {live:0}, {live:'false'}, {live:undefined}, {verified:true},
    {sha256:'a'.repeat(63)}, {sha256:'A'.repeat(64)}, {sha256:'z'.repeat(64)}, {sha256:[source.sha256]},
    {generated:'1704067200'}, {generated:0}, {generated:-1}, {generated:1.5}, {generated:1704067200000},
    {generated:Math.floor(Date.now()/1000)+3600}, {sha256:sha('first')},
  ].map(change => ({...source,...change}))];
  for (const value of invalid) {
    const d = catalogDraft(m => { m.items[1].price_source = value; });
    assert.throws(() => validManifest(d.id, d.raw), {code:'draft_held_or_invalid'});
    await refused(d);
  }
  await refused(catalogDraft(m => { m.text = m.text.replace('01.01.2024', '02.01.2024'); }));
  await refused(catalogDraft(m => { m.items.forEach(item => delete item.price_source); }));
  async function refused(d) {
    const h = harness(d);
    assert.equal((await h.preview()).error, 'draft_held_or_invalid');
    const r = await h.call({action:'private_moda_publish', mode:'photos', confirm:sha('fake')});
    assert.equal(r.error, 'draft_held_or_invalid');
    assert.equal(h.state.claims + h.state.sends.length, 0);
  }
});

test('caption boundary uses visible characters and excludes internal provenance', async () => {
  const h = harness(catalogDraft());
  const p = await h.preview({advice:replacement});
  const advice = 'я'.repeat(1024 - p.length + replacement.length);
  const over = await h.preview({advice:advice+'я'});
  assert.equal(over.length, 1025);
  assert.equal(over.too_long, false);
  assert.equal(over.separate_text,true);
  assert.equal(h.state.claims + h.state.sends.length, 0);
  const text = await h.preview({advice:over.advice, mode:'text_only'});
  assert.equal(text.limit, 4096);
  assert.equal(text.too_long, false);
  assert.equal(text.html, over.html);
  const at = await h.preview({advice});
  assert.equal(at.length, 1024);
  assert.equal(at.too_long, false);
  assert(!at.html.includes(catalogNotice));
  assert.equal(at.separate_text,false);
  assert.equal((await h.publish({advice})).http, 200);
  assert.equal(JSON.parse(h.state.sends[0].form.get('media'))[0].caption, at.html);
});

for (const key of Object.keys(feeds.cases)) {
  test('GCC v1 ' + key + ' preserves item prices, paragraphs and native totals through confirmation', async () => {
    const d = feedDraft(key);
    assert.deepEqual(validateManifest(d.manifest,d.id), [...d.photos.keys()]);
    const h = harness(d), p = await h.preview();
    assert.equal(p.http, 200);
    assert.equal(p.html.includes('Итого:'), key!=='mixed');
    for(const item of d.manifest.items)assert(p.html.includes(money(item.price,item.currency)));
    assert.equal(p.html.split('</a> — ').length,4);
    assert.equal(h.state.sends.length, 0);
    const sent = await h.publish();
    assert.equal(sent.http, 200);
    const media = JSON.parse(h.state.sends[0].form.get('media'));
    assert.equal(media.length, 4);
    assert.equal(media[0].caption, p.html);
    const t = harness(d);
    const edited = {title:'Новая подборка', advice:'Проверьте форму и посадку перед покупкой.', mode:'text_only'};
    assert.equal((await t.publish(edited)).http, 200);
    const message = t.state.sends[0].form.get('text');
    assert.ok(message.includes(edited.advice));
    assert.equal(message.slice(message.indexOf('•')), p.html.slice(p.html.indexOf('•')));
  });
}

test('invalid currencies, imprecise prices and changed payment facts cannot reach Telegram', async () => {
  for (const change of [{currency:'EUR'}, {currency:null}, {currency:undefined}, {currency:'RUB'},
                         {price:0.001}, {url:'https://glasseslit.com.invalid/1'}]) {
    const d = feedDraft('mixed', m => Object.assign(m.items[0],change));
    assert.throws(() => validateManifest(d.manifest,d.id));
    assert.throws(() => validManifest(d.id,d.raw));
    const h = harness(d);
    assert.equal((await h.preview()).error, 'draft_held_or_invalid');
    assert.equal(h.state.claims, 0);
  }
  for (const [before, after] of [['49,95 USD','49,95 ₽'], ['14 990 ₽ + 70,05 USD','15 060,05 ₽'],
                                  ['70,05 USD','70,04 USD']]) {
    const h = harness(feedDraft('mixed', m => {m.text = m.text.replace(before,after);}));
    assert.equal((await h.preview()).error, 'draft_held_or_invalid');
    assert.equal(h.state.sends.length, 0);
  }
});

test('all five historical Moda categories preview and publish in the test transport', async () => {
  for (const category of ['clothing', 'bags', 'shoes', 'jewelry', 'accessories']) {
    const d = draft({category});
    const h = harness(d);
    const p = await h.preview();
    assert.equal(p.category, category);
    assert.equal(p.title, CATEGORY_TITLES[category]);
    assert.equal((await h.publish()).http, 200, category);
  }
});

test('manifest validation rejects held, public and malformed drafts', () => {
  const d = draft();
  const variants = [{...d.manifest, hold: true}, {...d.manifest, publication_allowed: true}, {...d.manifest, category: 'shirts'},
    {...d.manifest, items: d.manifest.items.slice(0, 2)}, {...d.manifest, id: 'other'},
    {...d.manifest, items: d.manifest.items.map((x, i) => i ? x : {...x, url: 'http://zarina.ru/x'})}];
  for (const m of variants) assert.throws(() => validManifest(d.id, JSON.stringify(m)));
  assert.equal(compose(d.manifest).html.split('\n').length, 9);
});

test('money matches the Control Center price format', () => {
  assert.equal(money(450), '450 ₽');
  assert.equal(money(3900), '3 900 ₽');
  assert.equal(money(1234567.5), '1 234 567,50 ₽');
});

test('a lost long text response after the album preserves ids and blocks replay',async()=>{
  const h=harness(draft());
  const post=h.ctx.telegram;
  h.ctx.telegram=(url,init)=>{
    if(url.endsWith('/sendMessage'))throw Error('timeout');
    return post(url,init);
  };
  const advice='Подчеркните линию плеч. '.repeat(50).trim();
  assert.equal((await h.publish({advice})).error,'delivery_unconfirmed');
  assert.equal(h.state.status,'uncertain');
  assert.equal(h.state.ids.length,4);
  assert.equal((await h.publish({advice})).error,'delivery_unconfirmed');
  assert.equal(h.state.sends.length,1);
});
