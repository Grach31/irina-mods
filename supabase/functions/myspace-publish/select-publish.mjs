import {permanentAccount,currentCard} from '../myspace-pwa/select-access.mjs';
import {attachPhotos,productParts,productText} from './telegram-photos.mjs';
const target='@stamboi';
export const owner='9983fe8e-9a69-4ed5-b8ec-f8e056c2f280';
const hex=x=>typeof x==='string' && /^[a-f0-9]{64}$/.test(x);
const need=ok=>{if(!ok)throw Error('select_publication_denied');};
const clean=value=>typeof value==='string'&&value.trim()&&!/[\u0000-\u0009\u000b-\u001f\u202a-\u202e\u2066-\u2069]/u.test(value);
const result=(body,status=200)=>({body,status});

const active=g=>g?.account===owner && g.owner===true && g.subject==='myspace' && !g.offline &&
  (permanentAccount(g) || (!g.permanent && Number.isSafeInteger(g.until) && Date.now()<g.until*1000));

// Verify the immutable, GCC-inspected offer and the current Publisher projection.
// Web pages and news have no such provenance, even on a registered domain.
function officialProduct(g,m){
  const shop=m.facts.shop;
  need(currentCard(g,m) && m.price_source?.kind==='catalog' && m.facts.kind==='product' &&
    typeof shop==='string' && Object.hasOwn(g.sources,shop) && g.sources[shop].publication===true &&
    [shop,'www.'+shop].includes(new URL(m.url).host) && hex(g.sources[shop].review) &&
    Array.isArray(m.photos) && m.photos.length<=3 && !!m.photos.length!==!!m.media_reason);
  if(!m.official){
    // Pre-transition cards have immutable catalog provenance, but no frame permission receipt.
    need(m.expires===g.previousEnd && !m.photos.length);
    return;
  }
  need(m.official.publication===true && (!m.photos.length || m.official.photos===true));
}

async function verifiedPhotos(m,c,collect){
  const seen=new Set(), frames=[];
  let size=0;
  for(const p of m.photos){
    const u=new URL(p.source);
    need(p.owner===m.url && p.profile==='moda_product' && u.protocol==='https:' && !u.username &&
      !u.password && !u.port && !u.hash && hex(p.source_sha256) && hex(p.jpeg_sha256) &&
      !seen.has(p.jpeg_sha256) && await c.hash(JSON.stringify([m.url,m.facts.sku??null,p.source]))===p.frame &&
      [p.width,p.height,p.original_width,p.original_height,p.bytes].every(Number.isSafeInteger) &&
      Math.min(p.width,p.height)>=300 && Math.max(p.width,p.height)<=2000 &&
      p.width<=p.original_width && p.height<=p.original_height && p.bytes>=100 &&
      (size+=p.bytes)<=2500000 && typeof p.jpeg==='string' && p.jpeg.length===4*Math.ceil(p.bytes/3));
    const bytes=Uint8Array.from(atob(p.jpeg),v=>v.charCodeAt(0));
    const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),
      n=>n.toString(16).padStart(2,'0')).join('');
    need(bytes.length===p.bytes && bytes[0]===255 && bytes[1]===216 && bytes[2]===255 &&
      bytes.at(-2)===255 && bytes.at(-1)===217 && digest===p.jpeg_sha256);
    seen.add(digest);
    if(!frames.length)frames.push({digest,...(collect?{bytes}:{})});
  }
  return frames;
}

async function prependCover(products,frames,collect){
  const cover=products[0].cover;
  if(cover===undefined)return; // Older immutable groups have no GCC-generated cover.
  need(products.length>=2 && products.length<=6 && frames.length===products.length &&
    products.every(m=>m.official?.photos===true) && cover.width===1080 && cover.height===1350 &&
    JSON.stringify(cover.sources)===JSON.stringify(frames.map(f=>f.digest)) &&
    Number.isSafeInteger(cover.bytes) && cover.bytes>=100 && cover.bytes<=900000 &&
    typeof cover.jpeg==='string' && cover.jpeg.length===4*Math.ceil(cover.bytes/3));
  const bytes=Uint8Array.from(atob(cover.jpeg),ch=>ch.charCodeAt(0));
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),
    n=>n.toString(16).padStart(2,'0')).join('');
  need(bytes.length===cover.bytes && bytes[0]===255 && bytes[1]===216 && bytes[2]===255 &&
    bytes.at(-2)===255 && bytes.at(-1)===217 && digest===cover.jpeg_sha256 && !cover.sources.includes(digest));
  frames.unshift({digest,...(collect?{bytes}:{})});
}

async function deliver(part,c,token){
  let method,init;
  if(part.frames.length){
    const form=new FormData();
    form.set('chat_id',target);
    method=attachPhotos(form,part.frames.map((p,i)=>({name:'photo'+i+'.jpg',bytes:p.bytes})),part.text,part.html);
    init={body:form};
  }else{
    method='sendMessage';
    init={headers:{'Content-Type':'application/json'},body:JSON.stringify({
      chat_id:target,text:part.text,...(part.html?{parse_mode:'HTML'}:{}),link_preview_options:{is_disabled:true}
    })};
  }
  const response=await c.telegram('https://api.telegram.org/bot'+token+'/'+method,{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),...init
  });
  const data=await response.json();
  // Only an explicit Bot API rejection can authorize a later, manual resume.
  if(response.status===429 && data?.ok===false && data.error_code===429 &&
    typeof data.description==='string' && data.description.trim() && !('result' in data) &&
    Number.isSafeInteger(data.parameters?.retry_after) && data.parameters.retry_after>0 &&
    data.parameters.retry_after<=2147483647)return {retryAfter:data.parameters.retry_after};
  const messages=Array.isArray(data.result)?data.result:[data.result];
  need(response.ok && data.ok===true && messages.length===Math.max(1,part.frames.length) &&
    messages.every(x=>Number.isSafeInteger(x?.message_id) && x.message_id>0));
  const ids=messages.map(x=>x.message_id);
  need(new Set(ids).size===ids.length);
  return ids;
}

export async function inspectText(b,c){
  return (await prepare(b,c,false)).preview;
}

async function prepare(b,c,collect){
  const grant=await c.verify();
  need(active(grant) && typeof b.id==='string' && /^[a-f0-9]{32}$/.test(b.id) &&
    Number.isInteger(b.index)&&b.index>=0&&b.index<20&&hex(b.fingerprint));
  const recipient=await c.hash(JSON.stringify(['select-profile',grant.subject]));
  const permanent=permanentAccount(grant),frames=[];
  async function load(index,fingerprint){
    const raw=await grant.card(b.id,index,fingerprint);
    need(typeof raw==='string' && await c.hash(raw)===fingerprint);
    const m=JSON.parse(raw), f=m.facts, url=new URL(m.url);
    need(m.recipient===recipient && m.publication_allowed===false && m.index===index && m.request_id===b.id &&
      hex(m.source_sha256) && hex(m.request_sha256) && f.url===m.url && clean(m.url) &&
      url.protocol==='https:' && !url.username && !url.password && !url.hash && !url.port &&
      (!/(^|\.)lamoda\.ru\.?$/i.test(url.hostname) ||
        permanent && m.official?.shop==='lamoda.ru') &&
      currentCard(grant,m) && Number.isSafeInteger(m.observed) && (permanent || m.observed<m.expires) && clean(f.name));
    if(permanent){
      officialProduct(grant,m);
      frames.push(...await verifiedPhotos(m,c,collect));
      // Drop the base64 immediately. Do not retain both representations of a large group.
      m.photos=m.photos.map(p=>p.jpeg_sha256);
    }
    return m;
  }
  const first=await load(b.index,b.fingerprint), all=[first];
  if(first.version==='select_group_v4'){
    need(first.facts.kind==='product' && first.members.length>0 && first.members.length<20);
    for(const ref of first.members){
      need(Number.isInteger(ref.index)&&ref.index>all.at(-1).index&&ref.index<20&&hex(ref.fingerprint));
      const part=await load(ref.index,ref.fingerprint);
      need(part.version==='select_piece_v4'&&part.facts.kind==='product'&&part.parent===b.index&&
        part.request_sha256===first.request_sha256&&(permanent || part.expires===first.expires)&&part.url===ref.url);
      all.push(part);
    }
  }else need(first.version==='select_card_v3'&&!first.members);
  need(new Set(all.map(m=>m.url)).size===all.length);
  const copy=await grant.copy(b);
  need(Number.isInteger(b.revision)&&b.revision>=0&&copy.revision===b.revision);
  const title=copy.revision?copy.title:first.title;
  const body=copy.revision?copy.body:first.body.replace(/\n\nЦены по каталогу \([^\n]+\)\. Текущие цены и наличие не проверялись\.$/u,'');
  need(clean(title)&&clean(body)&&!/(https?:|www\.|@)/iu.test(title+'\n'+body));
  const pieces=all.map(m=>{
    const f=m.facts;
    if(f.kind==='news'){
      need(clean(f.source));
      return [f.source,f.published_at,m.url].filter(Boolean).join('\n');
    }
    need(f.kind==='product' && /^[A-Z]{3}$/.test(f.currency) && /^\d+(\.\d+)?$/.test(f.price) &&
      Number(f.price)>0 && (f.currency!=='RUB'||f.price_rub===f.price));
    if(permanent)need(clean(f.shop) && !/[\r\n]/.test(f.name+f.shop) &&
      Number.isSafeInteger(Math.round(Number(f.price)*100)) && Math.round(Number(f.price)*100)/100===Number(f.price));
    const s=m.price_source;
    if(s)need(s.kind==='catalog'&&s.live===false&&s.sha256===m.source_sha256&&
        Number.isFinite(s.generated)&&s.generated>0&&s.generated<=m.observed);
    if(permanent)return;
    const date=new Date((s?.generated??m.observed)*1000).toISOString().slice(0,16).replace('T',' ')+' UTC';
    return [f.name,f.price+' '+f.currency,(s?'По каталогу от ':'Проверено ')+date+
      (s?'. Текущая цена и наличие не проверялись.':''),m.url].join('\n');
  });
  if(permanent)await prependCover(all,frames,collect);
  const text=permanent ? productText(title,body,all.map(m=>m.facts)) : [title,body,...pieces].join('\n\n');
  need(permanent || text.length<=4096);
  const parts=permanent ? productParts(text,frames) : [{kind:'text',text,frames:[]}];
  if(permanent){
    const photos=frames.map(p=>p.digest);
    const digest=await c.hash(JSON.stringify([target,b.id,b.index,b.fingerprint,copy.revision,text,
      parts.map(p=>[p.kind,p.text,p.frames.map(f=>f.digest)])]));
    return {preview:{text,format:'HTML',digest,photos,parts:parts.length,channel:target},permanent,parts,products:all};
  }
  const digest=await c.hash(JSON.stringify([target,b.id,b.index,b.fingerprint,copy.revision,text]));
  return {preview:{text,digest,channel:target},permanent,parts};
}

// Private moderation does not imply public text or media rights.
async function moderationCard(b,c){
  const grant=await c.verify();
  need(active(grant) && typeof b.id==='string' && /^[a-f0-9]{32}$/.test(b.id) &&
    Number.isInteger(b.index)&&b.index>=0&&b.index<20&&hex(b.fingerprint));
  const raw=await grant.card(b.id,b.index,b.fingerprint);
  need(typeof raw==='string'&&await c.hash(raw)===b.fingerprint);
  const m=JSON.parse(raw);
  need(m.recipient===await c.hash(JSON.stringify(['select-profile',grant.subject])) &&
    m.request_id===b.id&&m.index===b.index&&m.publication_allowed===false &&
    ['select_card_v3','select_group_v4'].includes(m.version)&&!('parent' in m)&&
    currentCard(grant,m));
  return m;
}

// One bounded round trip on the existing Publisher poll. Only the server starts
// a check. Never accept a probe from the browser or resume a timed-out attempt.
async function confirmSources(c,id,digest){
  const signal=AbortSignal.timeout(12000);
  const check=p_probe=>c.rpc('ms_select_check',{p_id:id,p_revision:digest,p_probe},signal);
  const pause=c.pause??(ms=>new Promise(resolve=>setTimeout(resolve,ms)));
  const first=await check(null);
  if(first?.error==='already_claimed')return first;
  const probe=first?.probe;
  need(first?.confirmed===false && typeof probe==='string' &&
    /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(probe));
  for(let n=0;n<16 && !signal.aborted;n++){
    await pause(700);
    const reply=await check(probe);
    if(reply?.error==='already_claimed')return reply;
    need(!signal.aborted && reply?.probe===probe && !reply.error);
    if(reply.confirmed===true)return {probe};
    need(reply.confirmed===false);
  }
  throw Error('select_gcc_unavailable');
}

async function publicationState(c,id,digest){
  const [row]=await c.db('myspace_editorial_publications?space=eq.select&source_id=eq.'+id+
    '&select=status,error_code,revision,next_part,select_retry_at');
  if(row?.status==='failed' && row.error_code==='telegram_429' && typeof row.select_retry_at==='string' &&
    Number.isFinite(Date.parse(row.select_retry_at)) && Number.isInteger(row.next_part) && row.next_part>=0 &&
    (!digest || row.revision===digest)){
    return {status:'retryable',retry_at:row.select_retry_at,next_part:row.next_part};
  }
  return {status:row?.status??'draft'};
}

export async function handleSelect(b,c,moderator){
  let claim;
  const id=b.id+'-'+b.index;
  try{
    need(moderator==='880098519' && ['select_preview','select_publish','select_status','select_reject'].includes(b.action));
    if(b.action==='select_status'||b.action==='select_reject'){
      await moderationCard(b,c);
      if(b.action==='select_status'){
        return result(await publicationState(c,id));
      }
      need(b.confirm===true);
      const rejected=await c.rpc('ms_ep_reject',{p_space:'select',p_id:id,p_revision:b.fingerprint,p_private_history:false});
      return result(rejected,rejected.error?409:200);
    }
    const prepared=await prepare(b,c,false);
    const {preview,parts,permanent}=prepared;
    // The compatibility path applies only to the old, dated text contract.
    const approved=()=>{
      if(permanent)return;
      const a=c.approval(preview.digest);
      need(a?.digest===preview.digest && a.text===true && a.sources===true && a.inspected===true &&
        a.channel===target && Number.isSafeInteger(a.expires) && Date.now()<a.expires*1000);
    };
    approved();
    if(b.action==='select_preview'){
      return result({...preview,...await publicationState(c,id,preview.digest)});
    }
    need(b.confirm===true && b.channel===target && b.digest===preview.digest);
    const credentials=await c.credentials();
    need(credentials.token && credentials.channel===target);
    const args={p_id:id,p_revision:b.digest,p_actor:owner};
    if(b.resume!==undefined){
      need(permanent && typeof b.resume==='string' && Number.isFinite(Date.parse(b.resume)));
      args.p_resume=b.resume;
    }
    if(permanent){
      let confirmation;
      try{confirmation=await confirmSources(c,id,b.digest);}
      catch{return result({error:'select_gcc_unavailable'},503);}
      if(confirmation.error)return result({error:'already_claimed'},409);
      // Re-read the projection after GCC answered. An acknowledgement can carry a revocation.
      try{
        const grant=await c.verify();
        need(permanentAccount(grant) && (await grant.copy(b)).revision===b.revision);
        for(const m of prepared.products)officialProduct(grant,m);
      }catch{return result({error:'select_sources_changed'},403);}
      args.p_probe=confirmation.probe;
      args.p_parts=parts.map(p=>({kind:p.kind,count:p.frames.length,
        copy_revision:b.revision,fingerprint:b.fingerprint}));
    }
    const reservation=await c.rpc('ms_select_claim',args);
    if(reservation?.error==='select_sources_changed')return result({error:reservation.error},409);
    if(!reservation?.attempt_id)return result({error:'already_claimed'},409);
    claim={p_space:'select',p_id:id,p_attempt:reservation.attempt_id};
    const checked=await prepare(b,c,true);
    need(checked.preview.digest===preview.digest && checked.permanent===permanent);
    approved();
    const start=reservation.next_part??0, receipts=reservation.message_ids??[];
    need(Number.isInteger(start) && start>=0 && start<parts.length &&
      (args.p_resume ? reservation.next_part===start : start===0) && Array.isArray(receipts) &&
      receipts.length===parts.slice(0,start).reduce((n,p)=>n+Math.max(1,p.frames.length),0) &&
      receipts.every(id=>Number.isSafeInteger(id) && id>0) && new Set(receipts).size===receipts.length);
    for(const [part,payload] of checked.parts.entries()){
      if(part<start)continue;
      if(permanent){
        const grant=await c.verify();
        need(permanentAccount(grant) && (await grant.copy(b)).revision===b.revision);
        for(const m of checked.products)officialProduct(grant,m);
      }
      const ids=await deliver(payload,c,credentials.token);
      if(permanent && ids.retryAfter){
        const retry=await c.rpc('ms_select_rate_limit',{p_id:id,p_attempt:claim.p_attempt,p_part:part,p_seconds:ids.retryAfter});
        need(typeof retry==='string' && Number.isFinite(Date.parse(retry)));
        return result({status:'retryable',retry_at:retry,next_part:part});
      }
      need(Array.isArray(ids) && ids.every(id=>!receipts.includes(id)));
      receipts.push(...ids);
      let stored=false;
      for(let i=0;i<3 && !stored;i++){
        try{
          const saved=await c.rpc('ms_ep_checkpoint',{...claim,p_part:part,p_ids:ids});
          stored=saved?.ok===true && saved.status===(part+1===parts.length?'published':'publishing') &&
            (!permanent || (saved.next_part===part+1 && JSON.stringify(saved.message_ids)===JSON.stringify(receipts)));
        }catch{ /* Retry only the receipt. */ }
      }
      need(stored);
    }
    return result({status:'published'});
  }catch{
    if(claim){
      try{await c.rpc('ms_ep_fail',{...claim,p_status:'uncertain',p_error:'delivery_unconfirmed'});}catch{}
      return result({error:'delivery_unconfirmed'},503);
    }
    return result({error:'select_publication_denied'},403);
  }
}
