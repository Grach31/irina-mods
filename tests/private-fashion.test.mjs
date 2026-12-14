import assert from 'node:assert/strict';
import {webcrypto,createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {createPrivateFashionReader,verifyFashionManifest} from '../miniapp/private-fashion.mjs';

globalThis.crypto??=webcrypto;
const id='fd-2026-12-06-'+'a'.repeat(64);
const root='fashion-daily/'+id;
const source='https://publisher.test/article';
const raw=Buffer.from([255,216,255,1,2,3]);
const hash=createHash('sha256').update(raw).digest('hex');
const object=root+'/'+hash+'.jpg';
const manifest={schema_version:1,mode:'private_fashion_daily',id,publication_allowed:false,
 publication_status:'unpublished',item:{id,title:'Показ коллекции',source_title:'A fashion show',
 source:'Publisher',url:source,event_source_url:source,summary:'Ателье представило коллекцию.',
 region:'world',date:'2026-12-04',event_date:'2026-12-03',added_at:'2026-12-06',
 published_at:'2026-12-04T13:00:00+03:00',discovered_at:'2026-12-06T10:00:00+03:00',
 article_sections:[{heading:'',paragraphs:['Коллекцию представили в декабре.']}],
 sources:[{title:'Publisher — A fashion show',url:source,date:'2026-12-04'}],
 photos:[{url:'https://publisher.test/photo.jpg',source_url:source,credit:'Photographer',
  caption:'Показ',rights:'unknown',object,sha256:hash,bytes:raw.length}]}};

function fixture(objects=new Map([[root+'/manifest.json',Buffer.from(JSON.stringify(manifest))],[object,raw]])){
 const folders=[...new Set([...objects.keys()].map(path=>path.split('/')[1]))].sort().reverse();
 const requests=[];
 const storage={
  async list(path,{limit,offset}){
   assert.equal(path,'fashion-daily');
   return {data:folders.slice(offset,offset+limit).map(name=>({name}))};
  },
  async download(path){
   requests.push(path);
   return objects.has(path)?{data:new Blob([objects.get(path)])}:{error:'missing'};
  }
 };
 return {objects,requests,reader:createPrivateFashionReader({storage:{from(name){
  assert.equal(name,'myspace-moda-drafts');return storage;
 }}},(callback,timeout,signal)=>callback(signal))};
}

test('reads an unpublished card with verified media and preserves separate dates',async()=>{
 const {reader,requests}=fixture();
 const [item]=await reader.load();
 assert.equal(item.event_date,'2026-12-03');
 assert.equal(item.date,'2026-12-04');
 assert.equal(item.added_at,'2026-12-06');
 assert.equal(item.photos[0].rights,'unknown');
 assert.equal(requests.filter(path=>path.endsWith('.jpg')).length,0);
 const url=await reader.photo(item,item.photos[0]);
 assert(url.startsWith('blob:'));
 assert.deepEqual(Buffer.from(await (await fetch(url)).arrayBuffer()),raw);
 reader.close();
 assert.equal(reader.owns(item),false);
 await assert.rejects(fetch(url));
});

test('rejects publication, foreign source or object path, and throws on invalid galleries',()=>{
 const altered=structuredClone(manifest);
 altered.publication_allowed=true;
 assert.throws(()=>verifyFashionManifest(altered,id));
 altered.publication_allowed=false;
 altered.item.photos[0].object='history/photo.jpg';
 assert.throws(()=>verifyFashionManifest(altered,id));
 altered.item.photos[0].object=object;
 altered.item.photos[0].source_url='https://foreign.test/article';
 assert.throws(()=>verifyFashionManifest(altered,id));
 altered.item.photos[0].source_url=source;
 altered.item.photos=Array(11).fill(altered.item.photos[0]);
 assert.throws(()=>verifyFashionManifest(altered,id));
});

test('preserves unknown event day, an independent announcement and an empty gallery',()=>{
 const variant=structuredClone(manifest);
 Object.assign(variant.item,{event_date:null,event_date_note:'Весной 2027 года.',
  announcement_date:'2026-12-02',photos:[]});
 const item=verifyFashionManifest(variant,id);
 assert.equal(item.event_date,null);
 assert.equal(item.event_date_note,'Весной 2027 года.');
 assert.equal(item.announcement_date,'2026-12-02');
 assert.equal(item.date,'2026-12-04');
 assert.deepEqual(item.photos,[]);
 delete variant.item.event_date_note;
 assert.throws(()=>verifyFashionManifest(variant,id));
 variant.item.event_date='2026-12-03';
 variant.item.announcement_date='2026-02-31';
 assert.throws(()=>verifyFashionManifest(variant,id));
});

test('optional rights and author metadata do not control private JPEG access',async()=>{
 const item=structuredClone(manifest);
 delete item.item.photos[0].rights;
 delete item.item.photos[0].credit;
 const {reader}=fixture(new Map([[root+'/manifest.json',Buffer.from(JSON.stringify(item))],[object,raw]]));
 try{
  const [card]=await reader.load();
  assert.equal(card.photos[0].credit,undefined);
  assert.match(await reader.photo(card,card.photos[0]),/^blob:/);
  Object.assign(item.item.photos[0],{author:'Фотограф',license:'Условия архива'});
  const [frame]=verifyFashionManifest(item,id).photos;
  assert.equal(frame.author,'Фотограф');assert.equal(frame.license,'Условия архива');
 }finally{reader.close()}
});

test('does not render a partial upload or tampered photo',async()=>{
 const fixture1=fixture();
 fixture1.objects.set(object,Buffer.from([255,216,255,3,2,1]));
 const [item]=await fixture1.reader.load();
 await assert.rejects(fixture1.reader.photo(item,item.photos[0]),/mismatch/);
 assert.throws(()=>fixture1.reader.photo({...item},item.photos[0]),/Unknown/);
 fixture1.reader.close();
 const fixture2=fixture(new Map([[object,raw]]));
 assert.deepEqual(await fixture2.reader.load(),[]);
 fixture2.reader.close();
});

test('owner can read the exact five-card GCC issue and all ten gallery objects',
 {skip:!process.env.GCC_FASHION_FIXTURE},async()=>{
 const exported=JSON.parse(readFileSync(process.env.GCC_FASHION_FIXTURE,'utf8'));
 const {reader}=fixture(new Map(Object.entries(exported.objects).map(([path,data])=>[path,Buffer.from(data,'hex')])));
 const cards=await reader.load();
 assert.equal(cards.length,5);
 const gallery=cards.find(card=>card.photos.length===10);
 assert(gallery);
 const pictures=await Promise.all(gallery.photos.map(photo=>reader.photo(gallery,photo)));
 assert(pictures.every(url=>url.startsWith('blob:')));
 assert.equal(new Set(pictures).size,10);
 reader.close();
});

test('reports unreadable and invalid cards separately without hiding verified text-only cards',async()=>{
 const good='fd-2026-12-07-'+'b'.repeat(64),bad='fd-2026-12-07-'+'c'.repeat(64),missing='fd-2026-12-07-'+'d'.repeat(64);
 const valid=structuredClone(manifest);
 valid.id=good;
 Object.assign(valid.item,{id:good,added_at:'2026-12-07',event_date:null,event_date_note:'В сезоне 2026/27.',photos:[]});
 const invalid=structuredClone(valid);invalid.id=bad;invalid.item.id=bad;delete invalid.item.event_date_note;
 const path=id=>'fashion-daily/'+id+'/manifest.json';
 const {reader,objects}=fixture(new Map([
  [path(good),Buffer.from(JSON.stringify(valid))],
  [path(bad),Buffer.from(JSON.stringify(invalid))],
  ['fashion-daily/'+missing+'/'+hash+'.jpg',raw],
 ]));
 const items=await reader.load();
 assert.deepEqual(items.map(item=>item.id),[good]);
 assert.deepEqual(reader.report(),{listed:3,loaded:1,unreadable:1,invalid:1});
 const recovered=structuredClone(valid);recovered.id=missing;recovered.item.id=missing;
 objects.set(path(missing),Buffer.from(JSON.stringify(recovered)));
 invalid.item.event_date_note='Дата события уточняется.';
 objects.set(path(bad),Buffer.from(JSON.stringify(invalid)));
 assert.equal((await reader.load()).length,3);
 assert.deepEqual(reader.report(),{listed:3,loaded:3,unreadable:0,invalid:0});
 reader.close();
 assert.equal(reader.report(),null);
});

test('only v2 can carry an explicitly unknown publication bound to its primary source',()=>{
 const v2=structuredClone(manifest);
 v2.schema_version=2;
 v2.item.date=v2.item.published_at=v2.item.sources[0].date=null;
 const card=verifyFashionManifest(v2,id);
 assert.equal(card.date,null);
 assert.equal(card.published_at,null);
 assert.equal(card.discovered_at,manifest.item.discovered_at);
 assert.equal(card.added_at,manifest.item.added_at);
 for(const change of [
  m=>m.schema_version=1,m=>m.schema_version=3,m=>delete m.item.date,m=>delete m.item.published_at,
  m=>m.item.published_at=m.item.discovered_at,m=>m.item.date=m.item.added_at,
  m=>m.item.sources[0].date=m.item.added_at,m=>m.item.sources.push({...m.item.sources[0]}),
  m=>m.item.sources[0].url+='-other',m=>m.item.discovered_at=null,m=>m.item.added_at=null,
  m=>m.item.photos[0].object='fashion-daily/other/'+hash+'.jpg',m=>m.publication_allowed=true
 ]){
  const changed=structuredClone(v2);change(changed);
  assert.throws(()=>verifyFashionManifest(changed,id));
 }
 assert.throws(()=>verifyFashionManifest({...manifest,schema_version:2},id));
});

test('mixed GCC issue preserves known and unknown publication, exact JPEG and owner scope',
 {skip:!process.env.GCC_FASHION_MIXED_FIXTURE},async()=>{
 const {objects}=JSON.parse(readFileSync(process.env.GCC_FASHION_MIXED_FIXTURE,'utf8'));
 const files=new Map(Object.entries(objects).map(([path,data])=>[path,Buffer.from(data,'hex')]));
 const {reader}=fixture(files);
 const cards=await reader.load();
 assert.deepEqual(reader.report(),{listed:4,loaded:4,unreadable:0,invalid:0});
 assert.equal(cards.filter(item=>item.date===null&&item.published_at===null).length,2);
 assert(cards.some(item=>item.date==='2026-10-04'));
 const pictures=[];
 for(const item of cards){
  assert(reader.owns(item));
  assert.equal(item.sources[0].url,item.url);
  for(const photo of item.photos){
   const url=await reader.photo(item,photo);
   assert(url.startsWith('blob:'));
   assert(photo.credit&&photo.rights&&photo.source_url===item.url);
   pictures.push(url);
  }
 }
 assert.equal(new Set(pictures).size,2);
 const unknown=cards.find(item=>!item.date&&item.photos.length);
 const path=unknown.photos[0].object;
 reader.close();
 assert(!reader.owns(unknown));
 files.get(path)[4]^=1;
 const bad=fixture(files).reader;
 const item=(await bad.load()).find(row=>row.id===unknown.id);
 await assert.rejects(bad.photo(item,item.photos[0]),/mismatch/);
 bad.close();
});
