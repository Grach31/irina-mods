// Owner-only Fashion Daily cards in the existing My Space private bucket.
const BUCKET='myspace-moda-drafts';
const PREFIX='fashion-daily';
const CARD=/^fd-\d{4}-\d{2}-\d{2}-[a-f0-9]{64}$/;
const HASH=/^[a-f0-9]{64}$/;
const MAX_MANIFEST=512000,MAX_PHOTO=2000000,PAGE=100;

function requireValue(condition,message){if(!condition)throw Error(message)}
function https(value){
 try{
  const url=new URL(value);
  return typeof value==='string'&&value.length<=2048&&!/[\x00-\x20\x7f\\]/.test(value)&&
   url.protocol==='https:'&&!!url.hostname&&!url.username&&!url.password&&!url.port&&!url.hash;
 }catch{return false}
}
const text=value=>typeof value==='string'&&value.trim()&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value);
const day=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&
 !Number.isNaN(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;
const timestamp=value=>typeof value==='string'&&day(value.slice(0,10))&&Number.isFinite(Date.parse(value));

export function verifyFashionManifest(manifest,id){
 requireValue([1,2].includes(manifest?.schema_version)&&manifest.mode==='private_fashion_daily'&&
  manifest.id===id&&CARD.test(id)&&manifest.publication_allowed===false&&
  manifest.publication_status==='unpublished','Invalid private Fashion Daily manifest');
 const item=manifest.item;
 // v2 explicitly represents an unknown publication. v1 retains its original validation.
 const undated=manifest.schema_version===2;
 requireValue(item?.id===id&&['title','source_title','summary','source'].every(key=>text(item[key]))&&
  https(item.url)&&https(item.event_source_url)&&['ru','world'].includes(item.region)&&
  (undated?item.date===null&&item.published_at===null:day(item.date)&&timestamp(item.published_at))&&
  (day(item.event_date)||(item.event_date===null&&text(item.event_date_note)
   &&item.event_date_note.length<=1200))&&day(item.added_at)&&
  timestamp(item.discovered_at)&&id.startsWith('fd-'+item.added_at+'-'),'Invalid private Fashion Daily card');
 requireValue(!Object.hasOwn(item,'announcement_date')||day(item.announcement_date),
  'Invalid Fashion Daily announcement date');
 requireValue(Array.isArray(item.article_sections)&&item.article_sections.every(section=>
  section&&typeof section.heading==='string'&&Array.isArray(section.paragraphs)&&
  section.paragraphs.every(text)),'Invalid Fashion Daily body');
 requireValue(Array.isArray(item.sources)&&item.sources.length&&item.sources.every(source=>
  text(source?.title)&&https(source.url)&&(source.date===null||timestamp(source.date)))&&
  item.sources.some(source=>source.url===item.url)&&item.sources.some(source=>source.url===item.event_source_url),
 'Invalid Fashion Daily source');
 if(undated){
  const primary=item.sources.filter(source=>source.url===item.url);
  requireValue(primary.length===1&&primary[0].date===null,'Invalid Fashion Daily publication');
 }
 const photoKeys=new Set();
 requireValue(Array.isArray(item.photos)&&item.photos.length<=10,'Invalid Fashion Daily gallery');
 const photos=item.photos.map(photo=>{
  requireValue(https(photo?.url)&&https(photo.source_url)&&item.sources.some(source=>source.url===photo.source_url)&&
   typeof photo.caption==='string','Invalid Fashion Daily photo provenance');
  const bound={url:photo.url,source_url:photo.source_url,credit:photo.credit,rights:photo.rights,
   license:photo.license,author:photo.author,photographer:photo.photographer,
   rights_verified:photo.rights_verified,alt:photo.caption};
  const copied=Object.hasOwn(photo,'object')||Object.hasOwn(photo,'sha256')||Object.hasOwn(photo,'bytes');
  if(copied){
   requireValue(typeof photo.sha256==='string'&&HASH.test(photo.sha256)&&
    photo.object===PREFIX+'/'+id+'/'+photo.sha256+'.jpg'&&
    Number.isInteger(photo.bytes)&&photo.bytes>0&&photo.bytes<=MAX_PHOTO,'Invalid private photo object');
   Object.assign(bound,{object:photo.object,sha256:photo.sha256,bytes:photo.bytes});
  }
  const key=bound.object||bound.url;
  requireValue(!photoKeys.has(key),'Duplicate Fashion Daily photo');
  photoKeys.add(key);
  return bound;
 });
 // Explicit allowlist prevents a stored item from enabling unrelated public UI operations.
 return {id,title:item.title,source_title:item.source_title,source:item.source,url:item.url,
  summary:item.summary,region:item.region,date:item.date,published_at:item.published_at,event_date:item.event_date,
  ...(item.event_date===null?{event_date_note:item.event_date_note}:{}),
  ...(item.announcement_date?{announcement_date:item.announcement_date}:{}),
  added_at:item.added_at,discovered_at:item.discovered_at,event_source_url:item.event_source_url,
  credit:item.credit,license:item.license,author:item.author,photographer:item.photographer,rights:item.rights,
  rights_verified:item.rights_verified??manifest.rights_verified,
  article_sections:item.article_sections,sources:item.sources,photos};
}

async function bytes(blob,limit){
 requireValue(blob&&blob.size>0&&blob.size<=limit,'Invalid private object size');
 return new Uint8Array(await blob.arrayBuffer());
}
async function sha(raw){
 return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',raw)),
  byte=>byte.toString(16).padStart(2,'0')).join('');
}

export function createPrivateFashionReader(client,deadline){
 const store=client.storage.from(BUCKET),scope=new AbortController(),owned=new WeakSet();
 const images=new Map(),catalog=new Map(),urls=new Set();
 let loading=null,lastReport=null;

 async function call(callback){
  return deadline(async signal=>{
   const value=await callback(signal);
   requireValue(!signal.aborted&&!scope.signal.aborted,'Private Fashion Daily request cancelled');
   return value;
  },10000,scope.signal);
 }
 async function download(path,signal){
  const result=await store.download(path,{},{signal,cache:'no-store'});
  requireValue(!result.error,'Private Fashion Daily object unavailable');
  return result.data;
 }
 async function loadRows(){
  const ids=new Set();
  for(let offset=0;;offset+=PAGE){
   const rows=await call(async signal=>store.list(PREFIX,
    {limit:PAGE,offset,sortBy:{column:'name',order:'desc'}},{signal,cache:'no-store'}));
   requireValue(!rows.error&&Array.isArray(rows.data),'Private Fashion Daily list unavailable');
   let added=0;
   for(const row of rows.data){
    if(typeof row?.name!=='string'||!CARD.test(row.name)||ids.has(row.name))continue;
    ids.add(row.name);added++;
   }
   if(rows.data.length<PAGE)break;
   requireValue(added>0,'Private Fashion Daily page repeated');
  }
  const pending=[...ids];
  const result=new Array(pending.length);
  let unreadable=0,invalid=0;
  async function loadNext(){
   for(let pos=0;pos<pending.length;pos++){
    // The slot marker prevents competing downloads of the same manifest.
    if(result[pos]!==undefined)continue;
    result[pos]=null;
    const id=pending[pos];
    let stage='read';
    try{
     if(!catalog.has(id)){
      const item=await call(async signal=>{
       const raw=await bytes(await download(PREFIX+'/'+id+'/manifest.json',signal),MAX_MANIFEST);
       stage='validation';
       const item=verifyFashionManifest(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw)),id);
       stage='read';
       return item;
      });
      if(scope.signal.aborted)return;
      owned.add(item);
      catalog.set(id,item);
     }
     result[pos]=catalog.get(id);
    }catch{
     // Keep good cards, but distinguish read failures from invalid manifests.
     if(scope.signal.aborted)return;
     if(stage==='validation')invalid++;
     else unreadable++;
    }
   }
  }
  await Promise.all(Array.from({length:Math.min(4,pending.length)},loadNext));
  const items=result.filter(Boolean);
  if(!scope.signal.aborted)lastReport={listed:pending.length,loaded:items.length,unreadable,invalid};
  return items;
 }

 return {
  owns(item){return !scope.signal.aborted&&owned.has(item)},
  load(){
   if(!loading){
    lastReport=null;
    loading=loadRows().finally(()=>loading=null);
   }
   return loading;
  },
  report(){return !scope.signal.aborted&&lastReport?{...lastReport}:null},
  photo(item,photo){
   requireValue(!scope.signal.aborted&&owned.has(item)&&item.photos.includes(photo)&&photo.object,
    'Unknown private Fashion Daily photo');
   if(!images.has(photo.object)){
    const request=call(async signal=>{
     const blob=await download(photo.object,signal),raw=await bytes(blob,MAX_PHOTO);
     requireValue(raw.length===photo.bytes&&raw[0]===255&&raw[1]===216&&raw[2]===255&&
      await sha(raw)===photo.sha256,'Private Fashion Daily photo mismatch');
     requireValue(!signal.aborted&&!scope.signal.aborted,'Private Fashion Daily photo cancelled');
     const url=URL.createObjectURL(new Blob([raw],{type:'image/jpeg'}));
     urls.add(url);
     return url;
    });
    images.set(photo.object,request);
    request.catch(()=>images.delete(photo.object));
   }
   return images.get(photo.object);
  },
  close(){
   scope.abort();catalog.clear();images.clear();lastReport=null;
   for(const url of urls)URL.revokeObjectURL(url);
   urls.clear();
  }
 };
}
