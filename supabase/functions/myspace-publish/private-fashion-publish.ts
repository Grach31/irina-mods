// Publishing photos requires the owner's approval of the exact private edition bytes.
import {approvedDigest,boundedObject,hashObject,SHA256} from './private-editorial-source.ts';
const ID=/^fd-\d{4}-\d{2}-\d{2}-[a-f0-9]{64}$/;
const need=(ok:unknown,code='editorial_unavailable')=>{if(!ok)throw Error(code)};
const link=(v:unknown)=>{
 need(typeof v==='string'&&!/[\x00-\x20\x7f\\]/.test(v),'editorial_photo_required');
 const u=new URL(String(v));
 need(u.protocol==='https:'&&u.hostname&&!u.username&&!u.password&&!u.port&&!u.hash,'editorial_photo_required');
 return u.href;
};
export async function ownerPrivateFashion(id:string,approvals:string|undefined,object:(path:string)=>Promise<Response>){
 need(ID.test(id));
 const approved=approvedDigest(approvals,id);
 const root='fashion-daily/'+id+'/';
 const raw=await boundedObject(await object(root+'manifest.json'),512000);
 const manifestHash=await hashObject(raw);
 if(approved)need(manifestHash===approved,'editorial_changed');
 const manifest=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
 need([1,2].includes(manifest?.schema_version)&&manifest.mode==='private_fashion_daily'&&manifest.id===id&&
  manifest.publication_allowed===false&&manifest.publication_status==='unpublished');
 const item=manifest.item;
 need(item?.id===id&&typeof item.title==='string'&&item.title.trim()&&typeof item.summary==='string'&&item.summary.trim());
 if(manifest.schema_version===2){
  need(item.date===null&&item.published_at===null&&Array.isArray(item.sources)&&
   item.added_at===id.slice(3,13)&&typeof item.discovered_at==='string'&&Number.isFinite(Date.parse(item.discovered_at)));
  const primary=item.sources.filter((row:any)=>row?.url===item.url);
  need(primary.length===1&&primary[0].date===null);
 }
 need(Array.isArray(item.photos)&&item.photos.length<=10,'editorial_photo_required');
 const textOnly=!approved||item.photos.length===0;
 const source=link(item.url);
 const links=new Set([source,...(Array.isArray(item.sources)?item.sources.map((row:any)=>link(row.url)):[])]);
 const byUrl=new Map<string,{object:string,sha256:string,bytes:number}>();
 const photos=(textOnly?[]:item.photos).map((row:any)=>{
  const url=link(row.url),source=link(row.source_url);
  need(links.has(source)&&typeof row.credit==='string'&&row.credit.trim(),'editorial_photo_required');
  need(typeof row.sha256==='string'&&SHA256.test(row.sha256)&&row.object===root+row.sha256+'.jpg'&&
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
   const bytes=await boundedObject(await object(photo.object),photo.bytes);
   need(bytes.length===photo.bytes&&await hashObject(bytes)===photo.sha256,'editorial_changed');
   return new Response(bytes.buffer,{headers:{'Content-Type':'image/jpeg'}});
  }};
}
