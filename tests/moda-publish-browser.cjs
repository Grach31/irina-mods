// End-to-end manual publication of private Moda drafts in a mobile browser.
// node tests/moda-publish-browser.cjs [--desktop] [--webkit]
// The page talks to the real myspace-publish private Moda handler, which runs here in
// Node with in-memory Storage, database and a test Telegram transport. Nothing leaves
// the machine and no real Telegram message is sent.
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const {chromium, webkit, devices} = require('playwright');

const {cases, feedCard} = require('./moda-feed-fixtures.cjs');
const desktop = process.argv.includes('--desktop');
const notice = 'Цены по каталогу (№ 1, 3 — 01.01.2024 00:00 UTC). Текущие цены и наличие не проверялись.';
const current = path.resolve(__dirname, '..');
const owner = '9983fe8e-9a69-4ed5-b8ec-f8e056c2f280';
const LABELS = {clothing:'Одежда',bags:'Сумки',shoes:'Обувь',jewelry:'Украшения',accessories:'Аксессуары'};
const mime = {'.html':'text/html','.css':'text/css','.js':'text/javascript','.mjs':'text/javascript',
 '.json':'application/json','.webmanifest':'application/manifest+json','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp'};
const art = fs.readFileSync(path.join(current, 'miniapp/assets/editorial/moda.webp'));
const sdk = fs.readFileSync(path.join(current,'miniapp/vendor/supabase-2.105.0.js'),'utf8')+'\nexport const createClient = supabase.createClient;';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const escape = s => s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#x27;');

async function main(){
 const {handlePrivateModa, money} = await import('../supabase/functions/myspace-publish/private-moda.ts');
 const photos = ['2026-10-23-looks','2026-10-26-looks','2026-11-01-looks','2026-10-19-looks']
  .flatMap(n => [n+'.jpg', n+'-2.jpg']).map(n => fs.readFileSync(path.join(current,'drafts/img',n)));
 const fixtures = new Map(), drafts = {};
 Object.keys(LABELS).forEach((category, n) => {
  const id = '2026-11-29-gcc-' + String(n + 1).repeat(40);
  const own = [0,1,2,3].map(i => Buffer.concat([photos[(n+i)%photos.length], Buffer.from([n,i])]));
  const keys = own.map(sha);
  const title = LABELS[category] + ' для встречи';
  const items = keys.slice(1).map((photo_sha256, i) => ({photo_sha256, name:'Вещь '+n+'-'+i, shop:'Shop '+i,
   url:'https://shop'+i+'.example/'+category+'/'+i, price:1000*(i+1)+n}));
  const lines = items.map(i => `• <a href="${escape(i.url)}">${escape(i.name)} — ${escape(i.shop)}</a> — ${money(i.price)}`);
  const total = items.reduce((s,i) => s+i.price, 0);
  const text = [`<b>${escape(title)}</b>`, '', 'Наденьте жакет с брюками и лоферами для встречи, а на выходных смените обувь на кеды.',
   '', ...lines, '', `<b>Итого ${money(total)}</b>`].join('\n');
  const manifest = {id,schema_version:1,mode:'private_preview',publication_allowed:false,rights_verified:false,
   cover_sha256:keys[0],source_archive_sha256:'a'.repeat(64),text,items,category,title};
  const raw = Buffer.from(JSON.stringify(manifest));
  fixtures.set('drafts/'+id, new Map([['manifest.json',raw],...keys.map((k,i) => [k+'.jpg',own[i]])]));
  drafts[category] = {id, manifest, title};
 });
 for (const [i, key] of Object.keys(cases).entries()) {
  const id = '2026-11-29-gcc-' + sha(key).slice(0,40);
  // Optional synthetic GCC cover and three JPEGs for local visual evidence.
  const own = [0,1,2,3].map(j => process.env.MODA_QA_MEDIA
   ? fs.readFileSync(path.join(process.env.MODA_QA_MEDIA,key+'-'+j+'.jpg'))
   : Buffer.concat([photos[(i+j)%photos.length], Buffer.from([i+6,j])]));
  const keys = own.map(sha);
  const manifest = feedCard(key, id, keys);
  if (key === 'mixed') {
   for (const i of [0,2]) {
    manifest.items[i].price_source = {kind:'catalog', sha256:sha('fixture'), generated:1704067200, live:false};
   }
   manifest.text = manifest.text.replace('\n\n•', '\n\n'+notice+'\n\n•');
  }
  fixtures.set('drafts/'+id, new Map([['manifest.json',Buffer.from(JSON.stringify(manifest))],
   ...keys.map((k,j) => [k+'.jpg',own[j]])]));
  drafts[key] = {id, manifest, title:manifest.title};
 }
 const publications = new Map(), sends = [];
 let attempts = 0;
 const json = (body, status=200) => new Response(JSON.stringify(body), {status});
 const ctx = {
  enabled:true, today:() => '2026-11-29', hash:async v => sha(v),
  credentials:async () => ({token:'TEST:TOKEN', channel:'@stamboi'}),
  object:async p => {
   const parts = p.split('/'), data = fixtures.get(parts.slice(0,2).join('/'))?.get(parts[2]);
   return data ? new Response(data) : new Response('', {status:404});
  },
  db:async q => {
   if (q.startsWith('myspace_publications?')) {
    const row = publications.get(q.match(/draft_id=eq\.([^&]+)/)[1]);
    return row ? [{status:row.status, telegram_message_ids:row.ids||[], error_code:row.error||null}] : [];
   }
   throw Error('unexpected db '+q);
  },
  rpc:async (name, p) => {
   const row = publications.get(p.p_id);
   if (name === 'ms_publication_decide') {
    if (['published','publishing','uncertain'].includes(row?.status)) return {error:{published:'already_published',publishing:'already_processing',uncertain:'delivery_unconfirmed'}[row.status]};
    if (row?.status === 'rejected') return {error:'rejected'};
    if (p.p_action === 'reject') { publications.set(p.p_id, {status:'rejected'}); return {ok:true, status:'rejected'}; }
    const attempt = 'attempt-'+(++attempts);
    publications.set(p.p_id, {status:'publishing', attempt});
    return {ok:true, attempt_id:attempt};
   }
   if (name === 'ms_publication_finish') {
    if (row?.attempt !== p.p_attempt) return false;
    Object.assign(row, {status:p.p_status, ids:p.p_ids||[], error:p.p_error||null});
    return true;
   }
   throw Error('unexpected rpc '+name);
  },
  telegram:async (url, init) => {
   const method = url.split('/').pop(), form = init.body;
   sends.push({method, text:form.get('text'), media:form.get('media') && JSON.parse(form.get('media'))});
   const caption = form.get('text') || (form.get('media') ? JSON.parse(form.get('media'))[0].caption : '');
   if (caption.includes(drafts.jewelry.title)) {
    return json({ok:false, error_code:403, description:'Forbidden: bot is not a member of the channel chat'}, 403);
   }
   const count = method === 'sendMediaGroup' ? JSON.parse(form.get('media')).length : 1;
   const result = Array.from({length:count}, (_, i) => ({message_id:700+sends.length*10+i}));
   return json({ok:true, result:method === 'sendMediaGroup' ? result : result[0]});
  },
 };

 const server = http.createServer((req,res) => {
  const key = decodeURIComponent(new URL(req.url,'http://localhost').pathname).replace(/^\/irina-mods\//,'') || 'index.html';
  const file = path.join(current,'miniapp',key);
  const local = fs.existsSync(file) && fs.statSync(file).isFile();
  res.writeHead(local || key.startsWith('media/') ? 200 : 404, {'Content-Type':mime[path.extname(file)]||'image/webp'});
  res.end(local ? fs.readFileSync(file) : key.startsWith('media/') ? art : Buffer.alloc(0));
 });
 await new Promise(r => server.listen(0,'127.0.0.1',r));
 const engine = process.argv.includes('--webkit') ? webkit : chromium;
 const browser = await engine.launch(engine===chromium && process.env.PW_CHANNEL ? {channel:process.env.PW_CHANNEL} : {});
 const context = await browser.newContext(desktop ? {viewport:{width:1440,height:900}} :
  {...devices['iPhone 13'],defaultBrowserType:undefined});
 const page = await context.newPage();
 page.setDefaultTimeout(18000);
 const errors = [], external = [];
 page.on('pageerror', e => errors.push(e.message));
 page.on('dialog', d => d.accept());
 await page.addInitScript(owner => {
  const encode = x => btoa(JSON.stringify(x)).replaceAll('=','').replaceAll('+','-').replaceAll('/','_');
  const exp = Math.floor(Date.now()/1000)+3600;
  const user = {id:owner,aud:'authenticated',role:'authenticated',email:'test@example.invalid'};
  const token = encode({alg:'HS256',typ:'JWT'})+'.'+encode({sub:owner,exp,role:'authenticated'})+'.dGVzdA';
  localStorage.setItem('myspace.auth.v1',JSON.stringify({user,access_token:token,refresh_token:'fixture',expires_in:3600,expires_at:exp,token_type:'bearer'}));
 }, owner);
 await page.route('https://**/*', async route => {
  const request = route.request(), u = new URL(request.url());
  const send = (body,type='application/json',status=200) => route.fulfill({status,contentType:type,
   body:Buffer.isBuffer(body)?body:Buffer.from(typeof body==='string'?body:JSON.stringify(body)),
   headers:{'access-control-allow-origin':'*','access-control-allow-headers':'*','cache-control':'no-store'}});
  if (u.hostname === 'api.telegram.org') { external.push(u.href); return send({ok:false},'application/json',500); }
  if (u.hostname === 'esm.sh') return send(sdk,'text/javascript');
  if (u.hostname === 'telegram.org') return send('','text/javascript');
  if (!u.hostname.endsWith('.supabase.co')) return send(art,'image/webp');
  const payload = request.postDataJSON() || {};
  if (u.pathname.startsWith('/storage/v1/object/list/')) {
   return send(payload.prefix === 'drafts' ? [...fixtures.keys()].reverse().map(k => ({name:k.split('/').at(-1)})) :
    [...(fixtures.get(payload.prefix)||[])].map(([name,bytes]) => ({name,id:name,updated_at:'2026-11-29T00:00:00Z',metadata:{size:bytes.length,eTag:name}})));
  }
  if (u.pathname.startsWith('/storage/v1/object/')) {
   const parts = u.pathname.split('/'), name = parts.at(-1), data = fixtures.get(parts.slice(-3,-1).join('/'))?.get(name);
   return send(data||{}, name.endsWith('.jpg') ? 'image/jpeg' : 'application/json', data ? 200 : 404);
  }
  if (u.pathname.startsWith('/auth/v1/')) return send({});
  assert(!['publish','editorial_publish'].includes(payload.action), 'only private Moda publication is exercised');
  if (payload.action?.startsWith('private_moda_')) {
   const result = await handlePrivateModa(payload, ctx, '880098519');
   return send(result.body, 'application/json', result.status);
  }
  if (payload.action === 'list') {
   return send({items:[...publications].map(([draft_id,row]) => ({draft_id,status:row.status})), private_moda_publication:true});
  }
  const data = {session_exchange:{token:'a'.repeat(64),can_moderate:true},count:{unread:0},
   preferences:{prefs:{center_categories:[],push_categories:[],quiet_start:1320,quiet_end:480},public_key:'A'.repeat(87)},
   editorial_list:{items:[]}}[payload.action] || {items:[],more:false,server_time:new Date().toISOString()};
  return send(data);
 });

 const dialog = page.locator('.moda-publish-dialog');
 const openCard = async category => {
  await page.locator('#list .draft').filter({has:page.getByRole('heading',{name:drafts[category].title,exact:true})}).click();
  await page.locator('#detail.visible').waitFor();
  assert.equal(await page.locator('#detailTitle').textContent(), drafts[category].title);
 };
 const capture = async key => {
  if (!process.env.MODA_QA_DIR) return;
  fs.mkdirSync(process.env.MODA_QA_DIR,{recursive:true});
  await page.screenshot({path:path.join(process.env.MODA_QA_DIR,(desktop?'desktop-':'mobile-')+key+'.png'),
   scale:'css',animations:'disabled'});
 };
 const back = async () => {
  await page.locator('#back').click();
  await page.waitForFunction(() => !document.querySelector('#detail').classList.contains('visible'));
 };
 const closeDialog = async () => { await dialog.locator('.ep-close').click(); await page.waitForFunction(() => !document.querySelector('.moda-publish-dialog').open); };
 const statusText = () => dialog.locator('.ep-message').textContent();
 try {
  await page.goto('http://127.0.0.1:'+server.address().port+'/irina-mods/',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(() => document.querySelector('#pwaBoot').classList.contains('hidden') && document.querySelector('#pwaGate').classList.contains('hidden'));
  await page.locator('#openModa').click();
  await page.waitForFunction(() => document.querySelectorAll('#list .draft').length >= 5);

  // 1. Clothing: preview, explicit confirmation, photo album (no rights gate).
  await openCard('clothing');
  await page.waitForFunction(()=>document.querySelector('#gallery img')?.naturalWidth>0);
  await capture('legacy');
  assert.deepEqual(await page.locator('#actions button').allTextContents(), ['Редактировать','Отклонить','Опубликовать в Telegram']);
  await page.locator('#actions [data-private-action="publish"]').click();
  await dialog.locator('.ep-copy').waitFor();
  assert.match(await dialog.locator('.mp-photos').textContent(), /Будут отправлены 4 фото/);
  assert.equal(await dialog.locator('.ep-copy b').first().textContent(), drafts.clothing.title);
  assert.equal(await dialog.locator('.ep-copy a').count(), 3);
  assert.equal(await dialog.locator('.ep-confirm').isDisabled(), true, 'confirmation is required');
  await dialog.locator('.mp-check').check();
  assert.equal(await dialog.locator('.ep-confirm').isDisabled(), false);
  assert.equal(sends.length, 0, 'nothing is sent before confirmation');
  await dialog.locator('.ep-confirm').click();
  await page.waitForFunction(() => /Опубликовано/.test(document.querySelector('.moda-publish-dialog .ep-message').textContent));
  assert.equal(sends.length, 1);
  assert.equal(sends[0].method, 'sendMediaGroup');
  assert.equal(sends[0].media.length, 4);
  assert.match(await dialog.locator('.ep-message a').getAttribute('href'), /^https:\/\/t\.me\/stamboi\/\d+$/);
  assert.equal(await dialog.locator('.ep-confirm').isDisabled(), true, 'no second send from the same dialog');
  await closeDialog();
  assert.equal((await page.locator('#actions').textContent()).trim(), 'Опубликовано в Telegram');
  await back();

  // 2. Bags: edit the advice, refresh the preview, choose the text-only version.
  await openCard('bags');
  await page.locator('#actions [data-private-action="edit"]').click();
  await dialog.locator('.ep-copy').waitFor();
  assert.equal(await dialog.locator('.mp-advice').isVisible(), true);
  assert.match(await dialog.locator('.mp-photos').textContent(), /Будут отправлены 4 фото/);
  const edited = 'Носите сумку через плечо с пальто и джинсами, а вечером возьмите её к платью и лодочкам.';
  await dialog.locator('.mp-advice').fill(edited);
  assert.equal(await dialog.locator('.mp-check').isDisabled(), true, 'an edit needs a fresh preview');
  assert.equal(await dialog.locator('.ep-confirm').isDisabled(), true, 'an edit needs a fresh preview');
  await dialog.locator('.mp-refresh').click();
  await page.waitForFunction(text => document.querySelector('.moda-publish-dialog .ep-copy')?.textContent.includes(text), edited);
  await dialog.locator('.mp-text-only').check();
  await page.waitForFunction(() => /без фото/.test(document.querySelector('.moda-publish-dialog .mp-photos').textContent));
  assert(await dialog.locator('.ep-copy').textContent().then(x => x.includes(edited)), 'the edit survives the mode change');
  await dialog.locator('.mp-check').check();
  assert.equal(await dialog.locator('.ep-confirm').textContent(), 'Опубликовать в Telegram без фото');
  await dialog.locator('.ep-confirm').click();
  await page.waitForFunction(() => /Опубликовано/.test(document.querySelector('.moda-publish-dialog .ep-message').textContent));
  assert.equal(sends.length, 2);
  assert.equal(sends[1].method, 'sendMessage');
  assert(sends[1].text.includes(edited));
  assert.equal([...sends[1].text.matchAll(/<a href="https:\/\/shop\d\.example\/bags\/\d">/g)].length, 3, 'links come from the manifest');
  await closeDialog();
  await back();

  // 3. Shoes: reject removes the draft from the queue without any Telegram call.
  await openCard('shoes');
  await page.locator('#actions [data-private-action="reject"]').click();
  await page.waitForFunction(() => !document.querySelector('#detail').classList.contains('visible'));
  assert.equal(publications.get(drafts.shoes.id).status, 'rejected');
  assert.equal(sends.length, 2);

  // 4. Jewelry: a Telegram refusal is shown and the draft stays retryable.
  await openCard('jewelry');
  await page.locator('#actions [data-private-action="publish"]').click();
  await dialog.locator('.ep-copy').waitFor();
  await dialog.locator('.mp-check').check();
  await dialog.locator('.ep-confirm').click();
  await page.waitForFunction(() => /нет доступа к каналу/.test(document.querySelector('.moda-publish-dialog .ep-message').textContent));
  assert.match(await statusText(), /Telegram: Forbidden: bot is not a member/);
  assert.equal(publications.get(drafts.jewelry.id).status, 'failed');
  await closeDialog();
  assert.match(await page.locator('#actions').textContent(), /можно повторить/);
  await back();

  // New GCC cards use the same manual controls and server. Every send stays in memory.
  assert.equal(sends.length, 3);
  for (const [key,[category,,products,total]] of Object.entries(cases)) {
   await openCard(key);
   assert.equal(await page.locator('#detailType').textContent(),category==='watches'?'Часы':'Очки');
   const text = await page.locator('#postText').textContent();
   for (const [name,,,,price] of products) assert(text.includes(name) && text.includes(price), name);
   assert(text.trimEnd().endsWith('Итого '+total),text);
   assert.deepEqual(await page.locator('#postText a').evaluateAll(a=>a.map(x=>x.href)),
    drafts[key].manifest.items.map(i=>i.url));
   assert(await page.locator('#detail').evaluate(e=>e.scrollWidth<=e.clientWidth+1),'detail overflows');
   for (let i=0;i<4;i++) {
    if(i) await page.locator('#galleryNext').click();
    await page.waitForFunction(i=>{
     const gallery=document.querySelector('#gallery'), image=gallery.querySelectorAll('img')[i];
     return image?.naturalWidth>0 && image.src.startsWith('blob:') &&
      Math.abs(gallery.scrollLeft-i*gallery.clientWidth)<1 &&
      document.querySelectorAll('#galleryDots .gallery-dot')[i]?.getAttribute('aria-current')==='true';
    },i);
    const image=page.locator('#gallery img').nth(i);
    await image.evaluate(img=>img.decode());
    const digest=await image.evaluate(async img=>{
     const bytes=await (await fetch(img.src)).arrayBuffer();
     return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),
      b=>b.toString(16).padStart(2,'0')).join('');
    });
    const m=drafts[key].manifest;
    assert.equal(digest,i===0?m.cover_sha256:m.items[i-1].photo_sha256);
    if(!i) await capture(key+'-cover');
   }
   await page.locator('#detail').evaluate(e=>e.scrollTop=e.scrollHeight);
   await page.waitForFunction(()=>{
    const total=document.querySelector('#postText b:last-of-type').getBoundingClientRect();
    return total.bottom<=document.querySelector('#actions').getBoundingClientRect().top;
   });
   await capture(key+'-prices');
   const intact = root => root.locator('.moda-amount').evaluateAll(nodes =>
    nodes.map(n => n.getClientRects().length === 1 && n.scrollWidth <= n.parentElement.clientWidth));
   const expected = Array(key==='mixed'?5:4).fill(true);
   assert.deepEqual(await intact(page.locator('#postText')),expected);
   const before = sends.length;
   await page.locator('#actions [data-private-action="edit"]').click();
   await dialog.locator('.ep-copy').waitFor();
   const preview = await dialog.locator('.ep-copy').textContent();
   assert(key==='mixed' ? !preview.includes('Итого') : preview.includes('Итого: '+total));
   assert.deepEqual(await dialog.locator('.ep-copy a').allTextContents(),products.map(([name])=>name));
   assert.deepEqual(await intact(dialog.locator('.ep-copy')),Array(key==='mixed'?3:4).fill(true));
   if(key==='mixed') {
    assert.equal((await dialog.locator('.ep-copy').textContent()).split(notice).length,1);
    assert(!(await dialog.locator('.mp-advice').inputValue()).includes('Цены по каталогу'));
    await dialog.locator('.mp-title').fill('Сравниваем три оправы');
    await dialog.locator('.mp-advice').fill('Выберите удобную форму и проверьте посадку.');
    assert(await dialog.locator('.ep-confirm').isDisabled());
    await dialog.locator('.mp-refresh').click();
    await page.waitForFunction(()=>document.querySelector('.moda-publish-dialog .ep-copy')?.textContent.includes('Сравниваем три оправы'));
    assert.equal((await dialog.locator('.ep-copy').textContent()).split(notice).length,1);
    await dialog.locator('.ep-copy b').last().evaluate(el=>el.scrollIntoView({block:'center'}));
    await capture('mixed-edit');
   }
   assert.equal(sends.length,before);
   assert(await dialog.locator('.ep-confirm').isDisabled());
   await dialog.locator('.mp-check').check();
   await dialog.locator('.ep-confirm').click();
   await page.waitForFunction(()=>/Опубликовано/.test(document.querySelector('.moda-publish-dialog .ep-message').textContent));
   assert.equal(sends.length,before+1);
   const album=sends.at(-1).media;
   assert.equal(album.length,4);
   assert(key==='mixed' ? !album[0].caption.includes('Итого') : album[0].caption.endsWith('<b>Итого: '+total+'</b>'));
   if(key==='mixed') {
    assert(album[0].caption.includes('Сравниваем три оправы'));
    assert.equal(album[0].caption.split(notice).length,1);
   }
   await closeDialog();
   await back();
   console.log(JSON.stringify({engine:engine.name(),key,total,viewport:page.viewportSize(),photos:album.length}));
  }

  // 5. The queue now holds accessories and the failed jewelry draft; history holds the rest.
  assert.equal(await page.locator('#modaCategories,#filters').count(),0);
  // Only private drafts remain in the active list.
  const ours = new Set(Object.values(drafts).map(d => d.title));
  const pending = (await page.locator('#list .draft h3').allTextContents()).filter(t => ours.has(t));
  assert.deepEqual(pending.sort(), [drafts.accessories.title, drafts.jewelry.title].sort());
  assert.equal(await page.locator('#list .draft').count(),2);
  await page.locator('#published').click();
  await page.waitForFunction(() => document.querySelectorAll('#list .draft').length >= 3);
  const history = (await page.locator('#list .draft h3').allTextContents()).filter(t => ours.has(t));
  assert.equal(history.length, 6, 'only decided private drafts are in history');
  for (const category of ['clothing','bags','shoes',...Object.keys(cases)]) assert(history.includes(drafts[category].title), category + ' in history');

  await openCard('mixed');
  assert((await page.locator('#postText').textContent()).includes('14 990 ₽ + 70,05 USD'));
  assert.equal(await page.locator('#actions button').count(),0);
  await capture('mixed-history');
  assert.equal(sends.length, 6);
  assert.deepEqual(external, [], 'the browser never calls Telegram');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({result:'PASS', sends:sends.map(s => s.method),
   statuses:Object.fromEntries(Object.entries(drafts).map(([c,d]) => [c, publications.get(d.id)?.status || 'queued']))}));
 } finally {
  await browser.close();server.close();
 }
}
main().catch(e => {console.error(e);process.exit(1)});
