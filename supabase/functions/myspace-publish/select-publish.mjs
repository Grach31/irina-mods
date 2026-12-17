// An approved text derivative only. A private card or photograph is never itself published.
const target='@stamboi';
export const owner='9983fe8e-9a69-4ed5-b8ec-f8e056c2f280';
const hex=x=>typeof x==='string' && /^[a-f0-9]{64}$/.test(x);
const need=ok=>{if(!ok)throw Error('select_publication_denied');};
const clean=value=>typeof value==='string'&&value.trim()&&!/[\u0000-\u0009\u000b-\u001f\u202a-\u202e\u2066-\u2069]/u.test(value);
const result=(body,status=200)=>({body,status});

export async function inspectText(b,c){
  const grant=await c.verify();
  need(grant?.account===owner && grant.owner===true && grant.subject==='myspace' && !grant.offline &&
    Date.now()<grant.until*1000 && typeof b.id==='string' && /^[a-f0-9]{32}$/.test(b.id) &&
    Number.isInteger(b.index)&&b.index>=0&&b.index<20&&hex(b.fingerprint));
  const recipient=await c.hash(JSON.stringify(['select-profile',grant.subject]));
  async function load(index,fingerprint){
    const raw=await grant.card(b.id,index,fingerprint);
    need(typeof raw==='string' && await c.hash(raw)===fingerprint);
    const m=JSON.parse(raw), f=m.facts, url=new URL(m.url);
    need(m.recipient===recipient && m.publication_allowed===false && m.index===index && m.request_id===b.id &&
      hex(m.source_sha256) && hex(m.request_sha256) && f.url===m.url && clean(m.url) &&
      url.protocol==='https:' && !url.username && !url.password && !url.hash && !url.port &&
      !/(^|\.)lamoda\.ru\.?$/i.test(url.hostname) &&
      Number.isSafeInteger(m.expires) && Date.now()<m.expires*1000 && m.expires*1000<=grant.expires &&
      Number.isSafeInteger(m.observed) && m.observed<m.expires && clean(f.name));
    return m;
  }
  const first=await load(b.index,b.fingerprint), all=[first];
  if(first.version==='select_group_v4'){
    need(first.facts.kind==='product' && first.members.length>0 && first.members.length<20);
    for(const ref of first.members){
      need(Number.isInteger(ref.index)&&ref.index>all.at(-1).index&&ref.index<20&&hex(ref.fingerprint));
      const part=await load(ref.index,ref.fingerprint);
      need(part.version==='select_piece_v4'&&part.facts.kind==='product'&&part.parent===b.index&&
        part.request_sha256===first.request_sha256&&part.expires===first.expires&&part.url===ref.url);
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
    const s=m.price_source;
    if(s)need(s.kind==='catalog'&&s.live===false&&s.sha256===m.source_sha256&&
        Number.isFinite(s.generated)&&s.generated>0&&s.generated<=m.observed);
    const date=new Date((s?.generated??m.observed)*1000).toISOString().slice(0,16).replace('T',' ')+' UTC';
    return [f.name,f.price+' '+f.currency,(s?'По каталогу от ':'Проверено ')+date+
      (s?'. Текущая цена и наличие не проверялись.':''),m.url].join('\n');
  });
  const text=[title,body,...pieces].join('\n\n');
  need(text.length<=4096);
  const digest=await c.hash(JSON.stringify([target,b.id,b.index,b.fingerprint,copy.revision,text]));
  return {text,digest,channel:target};
}

// Private moderation does not imply public text or media rights.
async function moderationCard(b,c){
  const grant=await c.verify();
  need(grant?.account===owner && grant.owner===true && grant.subject==='myspace' && !grant.offline &&
    Date.now()<grant.until*1000 && typeof b.id==='string' && /^[a-f0-9]{32}$/.test(b.id) &&
    Number.isInteger(b.index)&&b.index>=0&&b.index<20&&hex(b.fingerprint));
  const raw=await grant.card(b.id,b.index,b.fingerprint);
  need(typeof raw==='string'&&await c.hash(raw)===b.fingerprint);
  const m=JSON.parse(raw);
  need(m.recipient===await c.hash(JSON.stringify(['select-profile',grant.subject])) &&
    m.request_id===b.id&&m.index===b.index&&m.publication_allowed===false &&
    ['select_card_v3','select_group_v4'].includes(m.version)&&!('parent' in m)&&
    Number.isSafeInteger(m.expires)&&Date.now()<m.expires*1000&&m.expires*1000<=grant.expires);
  return m;
}

export async function handleSelect(b,c,moderator){
  let claim;
  const id=b.id+'-'+b.index;
  try{
    need(moderator==='880098519' && ['select_preview','select_publish','select_status','select_reject'].includes(b.action));
    if(b.action==='select_status'||b.action==='select_reject'){
      await moderationCard(b,c);
      if(b.action==='select_status'){
        const rows=await c.db('myspace_editorial_publications?space=eq.select&source_id=eq.'+id+'&select=status');
        return result({status:rows[0]?.status??'draft'});
      }
      need(b.confirm===true);
      const rejected=await c.rpc('ms_ep_reject',{p_space:'select',p_id:id,p_revision:b.fingerprint,p_private_history:false});
      return result(rejected,rejected.error?409:200);
    }
    const preview=await inspectText(b,c);
    // Explicit, expiring, per-derivative approval, separate from the private-use inspection.
    const approved=()=>{
      const a=c.approval(preview.digest);
      need(a?.digest===preview.digest && a.text===true && a.sources===true && a.inspected===true &&
        a.channel===target && Number.isSafeInteger(a.expires) && Date.now()<a.expires*1000);
    };
    approved();
    if(b.action==='select_preview'){
      const rows=await c.db('myspace_editorial_publications?space=eq.select&source_id=eq.'+id+'&select=status');
      return result({...preview,status:rows[0]?.status??'draft'});
    }
    need(b.confirm===true && b.channel===target && b.digest===preview.digest);
    const credentials=await c.credentials();
    need(credentials.token && credentials.channel===target);
    const reservation=await c.rpc('ms_select_claim',{p_id:id,p_revision:b.digest,p_actor:owner});
    if(!reservation?.attempt_id)return result({error:'already_claimed'},409);
    claim={p_space:'select',p_id:id,p_attempt:reservation.attempt_id};
    need((await inspectText(b,c)).digest===preview.digest);
    approved();
    const response=await c.telegram('https://api.telegram.org/bot'+credentials.token+'/sendMessage',{
      method:'POST',headers:{'Content-Type':'application/json'},redirect:'error',signal:AbortSignal.timeout(20000),
      body:JSON.stringify({chat_id:target,text:preview.text,link_preview_options:{is_disabled:true}})
    });
    const data=await response.json();
    need(response.ok && data.ok===true && Number.isSafeInteger(data.result?.message_id));
    for(let i=0;i<3;i++){
      try{
        const saved=await c.rpc('ms_ep_checkpoint',{...claim,p_part:0,p_ids:[data.result.message_id]});
        if(saved?.ok && saved.status==='published')return result({status:'published'});
      }catch{ /* Retry only the receipt. */ }
    }
    throw Error('checkpoint');
  }catch{
    if(claim){
      try{await c.rpc('ms_ep_fail',{...claim,p_status:'uncertain',p_error:'delivery_unconfirmed'});}catch{}
      return result({error:'delivery_unconfirmed'},503);
    }
    return result({error:'select_publication_denied'},403);
  }
}
