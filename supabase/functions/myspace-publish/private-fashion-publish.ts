// Public delivery requires the owner's approval of the exact private edition bytes.
const ID=/^fd-\d{4}-\d{2}-\d{2}-[a-f0-9]{64}$/;
const HASH=/^[a-f0-9]{64}$/;
const need=(ok:unknown,code='editorial_unavailable')=>{if(!ok)throw Error(code)};
const link=(v:unknown)=>{
 need(typeof v==='string'&&!/[\x00-\x20\x7f\\]/.test(v),'editorial_photo_required');
 const u=new URL(String(v));
 need(u.protocol==='https:'&&u.hostname&&!u.username&&!u.password&&!u.port&&!u.hash,'editorial_photo_required');
 return u.href;
};
const hash=async(raw:Uint8Array)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(raw).buffer)),
 v=>v.toString(16).padStart(2,'0')).join('');

async function bounded(response:Response,limit:number){
 need(response.ok&&response.body);
 const reader=response.body!.getReader(),chunks:Uint8Array[]=[];
 let size=0;
 try{
  for(;;){
   const {done,value}=await reader.read();
   if(done)break;
   size+=value.length;
   need(size<=limit,'media_size_invalid');
   chunks.push(value);
  }
 }finally{await reader.cancel().catch(()=>{});}
 need(size>0);
 const bytes=new Uint8Array(size);
 let offset=0;
 for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length}
 return bytes;
}

export async function ownerPrivateFashion(id:string,approvals:string|undefined,object:(path:string)=>Promise<Response>){
 need(ID.test(id));
 let approved:unknown;
 try{const data=JSON.parse(approvals||'{}');approved=data&&Object.hasOwn(data,id)?data[id]:undefined}catch{}
 const photosApproved=typeof approved==='string'&&HASH.test(approved);
 const root='fashion-daily/'+id+'/';
 const raw=await bounded(await object(root+'manifest.json'),512000);
 const manifestHash=await hash(raw);
 if(photosApproved)need(manifestHash===approved,'editorial_changed');
 const manifest=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
 need(manifest?.schema_version===1&&manifest.mode==='private_fashion_daily'&&manifest.id===id&&
  manifest.publication_allowed===false&&manifest.publication_status==='unpublished');
 const item=manifest.item;
 need(item?.id===id&&typeof item.title==='string'&&item.title.trim()&&typeof item.summary==='string'&&item.summary.trim());
 need(Array.isArray(item.photos)&&item.photos.length<=10,'editorial_photo_required');
 const textOnly=!photosApproved||item.photos.length===0;
 const source=link(item.url);
 const links=new Set([source,...(Array.isArray(item.sources)?item.sources.map((row:any)=>link(row.url)):[])]);
 const byUrl=new Map<string,{object:string,sha256:string,bytes:number}>();
 const photos=(textOnly?[]:item.photos).map((row:any)=>{
  const url=link(row.url),source=link(row.source_url);
  need(links.has(source)&&typeof row.credit==='string'&&row.credit.trim(),'editorial_photo_required');
  need(typeof row.sha256==='string'&&HASH.test(row.sha256)&&row.object===root+row.sha256+'.jpg'&&
   Number.isInteger(row.bytes)&&row.bytes>0&&row.bytes<=2000000&&!byUrl.has(url),'editorial_photo_required');
  byUrl.set(url,{object:row.object,sha256:row.sha256,bytes:row.bytes});
  // The byte-bound external approval, rather than the stored rights label,
  // authorizes this exact copy. The shared formatter preserves attribution.
  return {url,source_url:source,credit:row.credit,rights:'publisher_preview_hotlink'};
 });
 const paragraphs=Array.isArray(item.article_sections)?item.article_sections.flatMap((section:any)=>
  Array.isArray(section?.paragraphs)?section.paragraphs.filter((v:unknown)=>typeof v==='string'):[]):[];
 const telegram_text=[item.title,item.summary,...paragraphs].join('\n\n');
 return {item:{id,title:item.title,summary:item.summary,source:item.source,url:source,photos,telegram_text,approval_sha256:manifestHash},textOnly,
  mediaFetcher:async(input:URL|RequestInfo)=>{
   const photo=byUrl.get(String(input));if(!photo)return new Response(null,{status:404});
   const bytes=await bounded(await object(photo.object),photo.bytes);
   need(bytes.length===photo.bytes&&await hash(bytes)===photo.sha256,'editorial_changed');
   return new Response(bytes.buffer,{headers:{'Content-Type':'image/jpeg'}});
  }};
}
