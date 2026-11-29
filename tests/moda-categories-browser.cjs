// Private Moda category filters in a mobile browser.
// node tests/moda-categories-browser.cjs [DIR]
// DIR may hold real drafts/<id>/ folders (manifest.json and JPEGs) read back from private Storage.
// Without DIR the test builds one card per category plus a legacy v1 preview without category.
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const {chromium, devices} = require('playwright');

const current = path.resolve(__dirname, '..');
const owner = '9983fe8e-9a69-4ed5-b8ec-f8e056c2f280';
const LABELS = {clothing:'Одежда',bags:'Сумки',shoes:'Обувь',jewelry:'Украшения',accessories:'Аксессуары'};
const mime = {'.html':'text/html','.css':'text/css','.js':'text/javascript','.mjs':'text/javascript',
 '.json':'application/json','.webmanifest':'application/manifest+json','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp'};
const art = fs.readFileSync(path.join(current, 'miniapp/assets/editorial/moda.webp'));
const sdk = fs.readFileSync(path.join(current,'miniapp/vendor/supabase-2.105.0.js'),'utf8')+'\nexport const createClient = supabase.createClient;';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function synthetic(){
 const photos = ['2026-10-23-looks','2026-10-26-looks','2026-11-01-looks','2026-10-19-looks']
  .flatMap(n => [n+'.jpg', n+'-2.jpg']).map(n => fs.readFileSync(path.join(current,'drafts/img',n)));
 const fixtures = new Map();
 const add = (n, category) => {
  const id = '2026-11-29-gcc-' + String(n).repeat(40);
  const own = [0,1,2,3].map(i => Buffer.concat([photos[(n+i)%photos.length], Buffer.from([n,i])]));
  const keys = own.map(sha);
  const title = category ? 'Подборка ' + LABELS[category] : undefined;
  const manifest = {id,schema_version:1,mode:'private_preview',publication_allowed:false,rights_verified:false,
   cover_sha256:keys[0],source_archive_sha256:'a'.repeat(64),
   text:(category ? '<b>'+title+'</b>\n\n' : '<b>Старая подборка</b>\n\n') + 'Текст подборки. '.repeat(8),
   items:keys.slice(1).map((photo_sha256,i) => ({photo_sha256,name:'Вещь '+n+'-'+i,shop:'Shop',url:'https://example.test/'+n+'/'+i,price:1000+i})),
   ...(category ? {category,title} : {})};
  fixtures.set('drafts/'+id, new Map([['manifest.json',Buffer.from(JSON.stringify(manifest))],...keys.map((k,i) => [k+'.jpg',own[i]])]));
 };
 Object.keys(LABELS).forEach((category,i) => add(i+1, category));
 add(9, null);
 return fixtures;
}
function fromDirectory(dir){
 const fixtures = new Map();
 for (const id of fs.readdirSync(dir).sort()) {
  const folder = path.join(dir, id);
  if (!fs.statSync(folder).isDirectory()) continue;
  fixtures.set('drafts/'+id, new Map(fs.readdirSync(folder).map(name => [name, fs.readFileSync(path.join(folder,name))])));
 }
 assert(fixtures.size > 0, 'no draft folders in ' + dir);
 return fixtures;
}

async function main(){
 const fixtures = process.argv[2] ? fromDirectory(path.resolve(process.argv[2])) : synthetic();
 const manifests = [...fixtures.values()].map(files => JSON.parse(files.get('manifest.json')));
 const server = http.createServer((req,res) => {
  const key = decodeURIComponent(new URL(req.url,'http://localhost').pathname).replace(/^\/irina-mods\//,'') || 'index.html';
  const file = path.join(current,'miniapp',key);
  const local = fs.existsSync(file) && fs.statSync(file).isFile();
  const body = local ? fs.readFileSync(file) : key.startsWith('media/') ? art : Buffer.alloc(0);
  res.writeHead(local || key.startsWith('media/') ? 200 : 404, {'Content-Type':mime[path.extname(file)]||'image/webp'});
  res.end(body);
 });
 await new Promise(r => server.listen(0,'127.0.0.1',r));
 const browser = await chromium.launch(process.env.PW_CHANNEL ? {channel:process.env.PW_CHANNEL} : {});
 const ctx = await browser.newContext({...devices['iPhone 13'],defaultBrowserType:undefined});
 const page = await ctx.newPage();
 page.setDefaultTimeout(18000);
 const errors = [], storage = [];
 page.on('pageerror', e => errors.push(e.message));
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
  if (u.hostname === 'esm.sh') return send(sdk,'text/javascript');
  if (u.hostname === 'telegram.org') return send('','text/javascript');
  if (!u.hostname.endsWith('.supabase.co')) return send(art,'image/webp');
  const payload = request.postDataJSON() || {};
  if (u.pathname.startsWith('/storage/v1/object/list/')) {
   storage.push('list');
   return send(payload.prefix === 'drafts' ? [...fixtures.keys()].reverse().map(k => ({name:k.split('/').at(-1)})) :
    [...(fixtures.get(payload.prefix)||[])].map(([name,bytes]) => ({name,id:name,updated_at:'2026-11-29T00:00:00Z',metadata:{size:bytes.length,eTag:name}})));
  }
  if (u.pathname.startsWith('/storage/v1/object/')) {
   const parts = u.pathname.split('/'), name = parts.at(-1), data = fixtures.get(parts.slice(-3,-1).join('/'))?.get(name);
   storage.push(name.endsWith('.jpg') ? 'jpeg' : 'manifest');
   return send(data||{}, name.endsWith('.jpg') ? 'image/jpeg' : 'application/json', data ? 200 : 404);
  }
  if (u.pathname.startsWith('/auth/v1/')) return send({});
  assert(!['publish','editorial_publish'].includes(payload.action), 'fixture must never publish');
  const data = {session_exchange:{token:'a'.repeat(64),can_moderate:true},count:{unread:0},
   preferences:{prefs:{center_categories:[],push_categories:[],quiet_start:1320,quiet_end:480},public_key:'A'.repeat(87)},
   editorial_list:{items:[]}}[payload.action] || {items:[],more:false,server_time:new Date().toISOString()};
  return send(data);
 });
 const cards = () => page.locator('#list .draft').evaluateAll(list => list.map(card => ({
  label:card.querySelector('.pill').textContent, title:card.querySelector('h3').textContent})));
 try {
  await page.goto('http://127.0.0.1:'+server.address().port+'/irina-mods/',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(() => document.querySelector('#pwaBoot').classList.contains('hidden') && document.querySelector('#pwaGate').classList.contains('hidden'));
  await page.locator('#openModa').click();
  await page.waitForFunction(n => document.querySelectorAll('#list .draft').length >= n, manifests.length);
  const tabs = page.locator('#modaCategories');
  assert.equal(await tabs.isVisible(), true, 'category tabs visible for the owner');
  assert.deepEqual(await tabs.locator('button').allTextContents(), ['Все категории',...Object.values(LABELS)]);
  const all = await cards();
  for (const m of manifests) {
   const shown = all.filter(c => c.title === (m.title || c.title) && (m.category ? c.label === LABELS[m.category] : c.label === 'Приватная подборка'));
   assert(shown.length >= 1, 'card for ' + m.id);
  }
  const before = storage.length;
  for (const [category,label] of Object.entries(LABELS)) {
   await tabs.locator('[data-moda-category="'+category+'"]').click();
   const visible = await cards(), expected = manifests.filter(m => m.category === category);
   assert.equal(visible.length, expected.length, category);
   assert(visible.every(c => c.label === label), category + ' labels');
   assert.deepEqual(visible.map(c => c.title).sort(), expected.map(m => m.title).sort());
   assert.equal(await tabs.locator('[aria-pressed="true"]').textContent(), label);
   assert.match(await page.locator('#count').textContent(), new RegExp('^' + expected.length + ' '));
   if (!expected.length) continue;
   await page.locator('#list .draft').first().click();
   await page.locator('#detail.visible').waitFor();
   assert.equal(await page.locator('#detailType').textContent(), label);
   const title = await page.locator('#detailTitle').textContent();
   assert(expected.some(m => m.title === title));
   const text = (await page.locator('#postText').textContent()).trim();
   assert(!text.startsWith(title), 'title is not repeated in the text');
   await page.waitForFunction(() => document.querySelectorAll('#gallery .slide img').length === 4 && document.querySelector('#gallery').scrollLeft === 0);
   await page.waitForFunction(() => document.querySelector('#gallery .slide img').naturalWidth > 0);
   if (await page.locator('#galleryNext').isVisible()) await page.locator('#galleryNext').click();
   await page.locator('#back').click();
   await page.waitForFunction(() => !document.querySelector('#detail').classList.contains('visible'));
  }
  const opened = storage.filter(x => x !== 'jpeg').length;
  assert.equal(storage.slice(before).filter(x => x !== 'jpeg').length, 0, 'filters do not re-read the catalog');
  await tabs.locator('[data-moda-category="all"]').click();
  assert.equal((await cards()).length, all.length);
  await tabs.locator('[data-moda-category="bags"]').click();
  await page.locator('#filters [data-filter="looks"]').click();
  assert.equal(await tabs.isVisible(), false, 'tabs hidden for looks');
  assert.equal(await page.locator('#filters .tab.active').textContent(), 'Образы');
  await page.locator('#filters [data-filter="all"]').click();
  assert.equal(await tabs.locator('[aria-pressed="true"]').textContent(), 'Все категории', 'leaving picks resets the category');
  assert.equal((await cards()).length, all.length);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({result:'PASS',cards:all.length,categories:Object.fromEntries(Object.keys(LABELS).map(c => [c, manifests.filter(m => m.category===c).length])),
   storageRequests:storage.length,metadataRequests:opened}));
 } finally {
  await browser.close();server.close();
 }
}
main().catch(e => {console.error(e);process.exit(1)});
