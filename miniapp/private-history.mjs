// Private Time Machine history: existing owner Supabase session, owner-only bucket.
// The public style-time-machine.json catalog is read separately and never written.
const BUCKET='myspace-moda-drafts',PREFIX='history',MAX=5000000;
const ID=/^[a-z0-9][a-z0-9-]{2,95}$/,HASH=/^[a-f0-9]{64}$/,CONTROL=/[\x00-\x1f\x7f]/;
const MODE='private_history',TEXT_FIELDS={title:300,period:300,description:12000,then:12000,now:12000,category:300,archive:300,place:300,photographer:300};
const need=(ok,msg)=>{if(!ok)throw Error(msg)};
const digest=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
const object=(id,name)=>PREFIX+'/'+id+'/'+name;
const https=value=>{try{const url=new URL(value);return typeof value==='string'&&value.length<=2048&&url.protocol==='https:'&&!url.username&&!url.password&&!CONTROL.test(value)}catch{return false}};
const date=value=>typeof value==='string'&&/^\d{4}(?:-\d{2}-\d{2})?$/.test(value)&&value>='1000';
const EVENT={
 year:/^\d{4}$/,
 day:/^\d{4}-\d{2}-\d{2}$/,
 decade:/^(?:1[6-9]\d{2}|20[0-2]\d)s$/,
 approx:/^(?:(?:early|mid|late) (?:1[6-9]\d{2}|20[0-2]\d)s|circa \d{4})$/,
};
const eventDate=value=>{
 if(!value||typeof value!=='object'||Object.keys(value).sort().join(',')!=='end,precision,start')return false;
 if(!Object.hasOwn(EVENT,value.precision)||typeof value.start!=='string'||typeof value.end!=='string')return false;
 if(!EVENT[value.precision].test(value.start)||!EVENT[value.precision].test(value.end)||value.start>value.end)return false;
 if(value.precision==='day'){const start=new Date(value.start+'T00:00:00Z'),end=new Date(value.end+'T00:00:00Z');if(Number.isNaN(start.valueOf())||Number.isNaN(end.valueOf()))return false;}
 return true;
};

export function validateHistoryManifest(m,id){
 need(m&&m.schema_version===1&&m.mode===MODE&&m.id===id&&ID.test(id),'Invalid private history manifest');
 need(m.publication_allowed===false&&m.publication_status==='unpublished'&&m.rights_verified===true,'Invalid private history state');
 for(const [name,limit] of Object.entries(TEXT_FIELDS))need(typeof m[name]==='string'&&m[name].length>0&&m[name].length<=limit&&!CONTROL.test(m[name]),'Invalid private history text');
 need(Number.isInteger(m.year)&&m.year>=1&&m.year<=9999,'Invalid private history year');
 need(m.photo_year===null||(Number.isInteger(m.photo_year)&&m.photo_year>=1&&m.photo_year<=9999),'Invalid private history photo year');
 need(typeof m.archive_id==='string'&&m.archive_id.length>0&&m.archive_id.length<=100&&!CONTROL.test(m.archive_id),'Invalid private history accession');
 need(eventDate(m.event_date),'Invalid private history event date');
 need(https(m.source_url),'Invalid private history source');
 need(Array.isArray(m.photos)&&m.photos.length>=1&&m.photos.length<=3,'Invalid private history photo count');
 let captions=0;
 for(const photo of m.photos){
  need(photo&&https(photo.url)&&typeof photo.caption==='string'&&photo.caption.length>0&&photo.caption.length<=500&&
   https(photo.source_url)&&typeof photo.credit==='string'&&photo.credit.length>0&&photo.credit.length<=300&&https(photo.license),'Invalid private history photo');
  captions+=photo.caption.length;
 }
 need(captions<=4000,'Private history captions too long');
 const key=m.original_sha256;
 need(typeof key==='string'&&HASH.test(key)&&m.original_object===object(id,key+'.jpg')&&
  Number.isInteger(m.original_width)&&m.original_width>0&&m.original_width<=20000&&
  Number.isInteger(m.original_height)&&m.original_height>0&&m.original_height<=20000&&
  Number.isInteger(m.original_bytes)&&m.original_bytes>0&&m.original_bytes<=MAX&&
  https(m.license)&&typeof m.credit==='string'&&m.credit.length>0&&
  HASH.test(m.evidence_sha256||'')&&HASH.test(m.card_sha256||'')&&
  typeof m.collected_at==='string'&&m.collected_at.length>0&&m.collected_at.length<=40&&
  date(m.added_at)&&m.added_at_source==='archive_catalog','Invalid private history original binding');
 return {object:m.original_object,hash:key,bytes:m.original_bytes};
}

async function bytesOf(blob,limit){need(blob&&blob.size>0&&blob.size<=limit,'Invalid object size');return new Uint8Array(await blob.arrayBuffer())}
async function download(store,name,signal){const {data,error}=await store.download(name,{},{signal,cache:'no-store'});if(error)throw Error('Private object unavailable');return data}

export function createPrivateHistoryReader(client,deadline){
 const store=client.storage.from(BUCKET),scope=new AbortController(),photos=new Map(),ready=new Map();
 let catalog=null;
 async function readCatalog(signal){
  const folders=await store.list(PREFIX,{limit:40,sortBy:{column:'name',order:'desc'}},{signal,cache:'no-store'});
  need(!folders.error&&Array.isArray(folders.data),'Private history unavailable');
  const ids=[...new Set(folders.data.map(row=>row?.name).filter(name=>typeof name==='string'&&ID.test(name)))].slice(0,20);
  const rows=await Promise.all(ids.map(async id=>{
   const files=await store.list(PREFIX+'/'+id,{limit:100},{signal,cache:'no-store'});
   need(!files.error&&Array.isArray(files.data),'Private history unavailable');
   const entries=new Map(files.data.map(file=>[file.name,file]));
   if(!entries.has('manifest.json'))return null;
   const manifestBlob=await download(store,object(id,'manifest.json'),signal);
   const raw=await bytesOf(manifestBlob,100000);
   const manifest=JSON.parse(new TextDecoder().decode(raw));
   const original=validateHistoryManifest(manifest,id);
   const name=original.hash+'.jpg';
   need(entries.has(name),'Private history original unavailable');
   return {id,type:'history',title:manifest.title,year:manifest.year,period:manifest.period,
    description:manifest.description,then:manifest.then,now:manifest.now,category:manifest.category,
    source_url:manifest.source_url,photos:manifest.photos,event_date:manifest.event_date,archive:manifest.archive,
    archive_id:manifest.archive_id,place:manifest.place,photographer:manifest.photographer,photo_year:manifest.photo_year,
    added_at:manifest.added_at,added_at_source:manifest.added_at_source,
    revision:await digest(raw),privatePreview:true,privateOriginal:original};
  }));
  need(!signal.aborted,'Private history cancelled');
  return rows.filter(Boolean);
 }
 return {
  load(){
   if(!catalog)catalog=deadline(readCatalog,15000,scope.signal).finally(()=>catalog=null);
   return catalog;
  },
  async photo(row){
   const key=row.revision;
   if(ready.has(key))return ready.get(key);
   if(photos.has(key))return photos.get(key);
   const request=deadline(async signal=>{
    const blob=await download(store,row.privateOriginal.object,signal);
    const bytes=await bytesOf(blob,MAX);
    need(bytes[0]===255&&bytes[1]===216&&bytes[2]===255&&await digest(bytes)===row.privateOriginal.hash,'Private history photo checksum mismatch');
    need(bytes.length===row.privateOriginal.bytes,'Private history photo size mismatch');
    need(!signal.aborted,'Private history cancelled');
    const url=URL.createObjectURL(blob.type==='image/jpeg'?blob:blob.slice(0,blob.size,'image/jpeg'));
    return {blob,url,release(){URL.revokeObjectURL(url)}};
   },12000,scope.signal);
   request.then(value=>ready.set(key,value),()=>photos.delete(key));
   photos.set(key,request);
   return request;
  },
  close(){
   scope.abort();catalog=null;
   for(const entry of ready.values())entry.release();
   ready.clear();photos.clear();
  }
 };
}
