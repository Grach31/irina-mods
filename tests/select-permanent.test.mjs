import {test} from 'node:test';
import assert from 'node:assert/strict';
import {appendFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {handleSelect,owner} from '../supabase/functions/myspace-publish/select-publish.mjs';
import {currentCard,permanentAccount} from '../supabase/functions/myspace-pwa/select-access.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const now=Math.floor(Date.now()/1000), url='https://www.gate31.ru/product/bag';
const shop='gate31.ru', source='https://cdn.insales-shop.ru/images/products/1/211/3344/bag.jpg';
const profile=hash('["select-profile","myspace"]');
const fingerprint=hash('review');
const signed={review:fingerprint,photos:true,publication:true,expires:null};

function setup(count=1,change=()=>{},cover=false){
  const cards=[], posts=[], checkpoints=[];
  const id='a'.repeat(32);
  const grant={subject:'myspace',account:owner,owner:true,offline:false,permanent:true,expires:null,
    previousEnd:now-600,until:null,sources:{[shop]:{...signed}},card:async(_,index)=>JSON.stringify(cards[index]),
    copy:async()=>({revision:1,title:'Сумка',body:'Я бы носила её с пальто.'})};
  for(let i=0;i<Math.max(1,Math.ceil(count/3));i++){
    const u=url+i, photos=[];
    for(let n=i*3;n<Math.min(i*3+3,count);n++){
      const bytes=Buffer.concat([Buffer.from([255,216,255]),Buffer.alloc(120,n),Buffer.from([255,217])]);
      const path=source.replace('bag.jpg','bag'+n+'.jpg');
      photos.push({owner:u,source:path,frame:hash(JSON.stringify([u,null,path])),profile:'moda_product',
        jpeg:bytes.toString('base64'),bytes:bytes.length,jpeg_sha256:hash(bytes),source_sha256:hash('original'+n),
        width:320,height:400,original_width:320,original_height:400});
    }
    const card={version:i?'select_piece_v4':count>3?'select_group_v4':'select_card_v3',
      ...(i?{parent:0}:{title:'Original',body:'Advice'}),recipient:profile,publication_allowed:false,
      request_id:id,index:i,url:u,source_sha256:hash('feed'),request_sha256:hash('request'),
      observed:now,expires:null,media_reason:photos.length?'':'photo_robots_denied',photos,
      facts:{name:'Сумка',shop,url:u,kind:'product',price:'240',currency:'RUB',price_rub:'240'},
      price_source:{kind:'catalog',generated:now-60,live:false,sha256:hash('feed')},official:{shop,...signed}};
    change(card,i);
    cards.push(card);
  }
  if(cards.length>1)cards[0].members=cards.slice(1).map(m=>({index:m.index,url:m.url,fingerprint:hash(JSON.stringify(m))}));
  if(cover){
    const jpeg=Buffer.concat([Buffer.from([255,216,255]),Buffer.alloc(120,201),Buffer.from([255,217])]);
    cards[0].cover={width:1080,height:1350,bytes:jpeg.length,jpeg:jpeg.toString('base64'),
      jpeg_sha256:hash(jpeg),sources:cards.map(m=>m.photos[0].jpeg_sha256)};
  }
  const cmd={id,index:0,revision:1,fingerprint:hash(JSON.stringify(cards[0]))};
  const ctx={hash,verify:async()=>grant,db:async()=>[],posts,checkpoints,probes:[],pause:async()=>{},
    approval:()=>assert.fail('manual approvals forbidden'),
    credentials:async()=>({token:'isolated',channel:'@stamboi'}),
    rpc:async(name,params)=>{
      if(name==='ms_select_check'){
        if(ctx.claim)return {error:'already_claimed'};
        if(params.p_probe===null){
          const probe=crypto.randomUUID();
          ctx.probes.push(probe);
          return {probe,confirmed:false};
        }
        assert.equal(params.p_probe,ctx.probes.at(-1));
        if(ctx.disconnected)return {probe:params.p_probe,confirmed:false};
        ctx.onSync?.();
        return {probe:ctx.reply??params.p_probe,confirmed:true};
      }
      if(name==='ms_select_claim'){
        assert.equal(params.p_probe,ctx.probes.at(-1));
        if(ctx.claim)return {error:'already_claimed'};
        ctx.claim=params;
        ctx.onClaim?.();
        return {attempt_id:'one'};
      }
      if(name==='ms_ep_checkpoint'){
        if(ctx.lostReceipt)throw Error('timeout');
        checkpoints.push(params);
        return {ok:true,next_part:checkpoints.length,message_ids:checkpoints.flatMap(p=>p.p_ids),
          status:checkpoints.length===ctx.claim.p_parts.length?'published':'publishing'};
      }
      assert.equal(name,'ms_ep_fail');
      ctx.failure=params.p_status;
    },
    telegram:async(endpoint,init)=>{
      posts.push({endpoint,body:init.body});
      if(ctx.lost)throw Error('timeout');
      const group=endpoint.endsWith('/sendMediaGroup');
      const result=group?JSON.parse(init.body.get('media')).map((_,i)=>({message_id:i+1+checkpoints.length*10})):{message_id:123+checkpoints.length};
      return Response.json({ok:true,result});
    }};
  const send=async(preview,override={})=>handleSelect({...cmd,...(preview?
    {action:'select_publish',confirm:true,digest:preview.digest,channel:preview.channel}:
    {action:'select_preview'}),...override},ctx,'880098519');
  return {grant,send,cards,ctx,posts,checkpoints};
}

test('disconnected GCC leaves the draft editable, reconnect requires a new probe, no background send',async()=>{
  for(const n of [0,1,4]){
    const {ctx,send,grant}=setup(n);
    ctx.disconnected=true;
    const {body}=await send();
    assert.equal(ctx.probes.length,0);
    assert.equal((await send(body)).body.error,'select_gcc_unavailable');
    assert.equal((await send()).body.status,'draft');
    ctx.disconnected=false;
    ctx.reply=ctx.probes[0];
    assert.equal((await send(body,{probe:ctx.reply})).status,503);
    assert.ok(!ctx.claim && !ctx.failure && !ctx.posts.length && !ctx.checkpoints.length);
    delete ctx.reply;
    grant.copy=async()=>({revision:2,title:'Правка',body:'Новый текст.'});
    assert.equal((await send(body)).status,403);
    const revised=await send(null,{revision:2});
    assert.match(revised.body.text,/Правка/);
    assert.equal((await send(revised.body,{revision:2})).status,200);
    assert.equal((await send(revised.body,{revision:2})).status,409);
    assert.equal(new Set(ctx.probes).size,3);
    assert.equal(ctx.posts.length,revised.body.parts);
    assert.equal(ctx.checkpoints.length,ctx.posts.length);
  }
});

test('an acknowledgement delivering a revocation or concurrent edit cannot claim the preview',async()=>{
  for(const change of [g=>g.sources={},g=>g.sources[shop].photos=false,g=>g.sources[shop].publication=false,
    g=>g.sources[shop].review=hash('replacement'),g=>g.copy=async()=>({revision:2})]){
    const {ctx,send,grant}=setup(4);
    const {body}=await send();
    ctx.disconnected=true;
    assert.equal((await send(body)).status,503);
    ctx.onSync=()=>change(grant);
    ctx.disconnected=false;
    assert.equal((await send(body)).body.error,'select_sources_changed');
    assert.ok(!ctx.claim && !ctx.failure && !ctx.posts.length && !ctx.checkpoints.length);
  }
});

test('official products publish the exact revision and only verified JPEG bytes with no approval secret',async()=>{
  for(const n of [0,1,3,11,60]){
    const {send,ctx,posts,checkpoints,cards}=setup(n);
    const {body,status}=await send();
    assert.equal(status,200);
    assert.deepEqual(body.photos,cards.flatMap(m=>m.photos.slice(0,1).map(p=>p.jpeg_sha256)));
    assert.ok(body.text.includes('240 ₽') && body.text.includes('Я бы носила'));
    assert.equal(posts.length,0);
    assert.ok(!JSON.stringify(body).includes('jpeg'));
    assert.equal((await send(body,{confirm:false})).status,403);
    assert.equal((await send(body,{digest:'0'.repeat(64)})).status,403);
    assert.equal((await send(body,{revision:2})).status,403);
    assert.equal((await send(body)).status,200);
    assert.equal((await send(body)).status,409);
    assert.equal(posts.length,body.parts);
    assert.equal(checkpoints.length,body.parts);
    assert.equal(ctx.claim.p_parts[0].copy_revision,1);
    assert.ok(!JSON.stringify(ctx.claim).includes('Сумка'));
    const actual=[];
    for(const post of posts){
      if(post.body instanceof FormData){
        for(const v of post.body.values())if(v instanceof Blob)actual.push(hash(new Uint8Array(await v.arrayBuffer())));
      }else assert.equal(JSON.parse(post.body).chat_id,'@stamboi');
    }
    assert.deepEqual(actual,body.photos);
    if(n===1)assert.equal(posts[0].body.get('caption'),body.text);
    if(n===3)assert.equal(posts[0].body.get('parse_mode'),'HTML');
    if(n===60)assert.deepEqual(posts.map(p=>p.endpoint.split('/').pop()),['sendMediaGroup','sendMediaGroup','sendMessage']);
  }
});

test('one bad product, age, publication permission, host, price or frame closes the entire preview',async()=>{
  for(const mutate of [
    m=>m.official.review=hash('changed'), m=>delete m.official, m=>m.facts.kind='news',
    m=>m.official.publication=false, m=>m.official.photos=false,m=>m.facts.shop='unknown.example',
    m=>m.url=m.facts.url='https://gate31.ru.other.example/bag', m=>m.price_source.sha256=hash('changed'),
    m=>m.expires=now-20, m=>m.photos[0].owner=url, m=>m.photos[0].frame=hash('changed'),
    m=>m.photos[0].source+='?swap',m=>m.photos[0].jpeg_sha256=hash('different')
  ]){
    const {send,ctx}=setup(4,(m,i)=>{if(i===1)mutate(m);});
    assert.equal((await send()).status,403,String(mutate));
    assert.ok(!ctx.claim && !ctx.posts.length);
  }
});

test('expiry, withdrawal and changed revision checked again after preview and after claim',async()=>{
  for(const change of [g=>g.sources={},g=>g.sources[shop].photos=false,g=>g.sources[shop].publication=false,
    g=>g.sources[shop].expires=now-1,g=>g.copy=async()=>({revision:2}),g=>g.owner=false]){
    for(const late of [false,true]){
      const {send,grant,ctx}=setup();
      const {body}=await send();
      if(late)ctx.onClaim=()=>change(grant);else change(grant);
      assert.equal((await send(body)).status,late?503:403);
      assert.equal(ctx.posts.length,0);
    }
  }
});

test('never resend Telegram on a lost response or checkpoint',async()=>{
  for(const failure of ['lost','lostReceipt']){
    const {send,ctx}=setup(3);
    const {body}=await send();
    ctx[failure]=true;
    assert.equal((await send(body)).status,503);
    assert.equal(ctx.failure,'uncertain');
    assert.equal((await send(body)).status,409);
    assert.equal(ctx.posts.length,1);
  }
});

test('only explicit shared mode can read the original historical expiry, with current rights',()=>{
  const {grant,cards}=setup(0);
  const old={...cards[0],expires:grant.previousEnd,observed:grant.previousEnd-60};
  delete old.official;
  assert.ok(permanentAccount(grant) && currentCard(grant,old));
  assert.ok(!currentCard(grant,{...old,expires:old.expires-1}));
  assert.ok(!currentCard({...grant,sources:{}},old));
  for(const bad of [{permanent:false},{owner:false},{account:'different'},{offline:true},{until:now+60}]){
    assert.ok(!permanentAccount({...grant,...bad}));
  }
});

test('one product line per exact URL, ordered media and a single caption or trailing message',async()=>{
  for(const n of [1,2,3,4,5,6,7,10,11,20]){
    const collage=n>=2 && n<=6;
    const {cards,ctx,send}=setup(3*n,(m,i)=>{
      const u=m.url+'?a=1&variant='+i;
      m.facts.name='Платье & <лён> «'+i+'»';
      m.url=m.facts.url=u;
      for(const p of m.photos){
        p.owner=u;
        p.frame=hash(JSON.stringify([u,null,p.source]));
      }
    },collage);
    const {body,status}=await send();
    assert.equal(status,200);
    assert.deepEqual(body.photos,[...(collage?[cards[0].cover.jpeg_sha256]:[]),
      ...cards.map(m=>m.photos[0].jpeg_sha256)]);
    assert.equal(body.format,'HTML');
    assert.equal(body.text.match(/<a href=/g).length,n);
    assert.ok(body.text.includes('Платье &amp; &lt;лён&gt;'));
    assert.ok(body.text.includes('?a=1&amp;variant=0'));
    assert.ok(!body.text.includes('не проверялись'));
    assert.equal(body.text.match(/<b>Итого:/g).length,1);
    assert.equal((await send(body)).status,200);
    const plan=ctx.claim.p_parts;
    assert.deepEqual(plan.map(p=>p.count),n>10?[10,n-10,0]:[n+Number(collage)]);
    const copy=[];
    for(const {body:b} of ctx.posts){
      if(typeof b==='string'){
        const data=JSON.parse(b);
        assert.equal(data.parse_mode,'HTML');
        copy.push(data.text);
      }else if(b.has('media')){
        const album=JSON.parse(b.get('media'));
        assert.ok(album.length>=2 && album.length<=10);
        for(const row of album)if(row.caption){
          assert.equal(row.parse_mode,'HTML');
          copy.push(row.caption);
        }
      }else if(b.has('caption'))copy.push(b.get('caption'));
    }
    assert.deepEqual(copy,[body.text]);
    assert.equal(ctx.checkpoints.length,plan.length);
  }
});

test('missing prices, mixed currencies, long paragraphs and link boundaries',async()=>{
  const {productText,productParts}=await import('../supabase/functions/myspace-publish/telegram-photos.mjs');
  const {visibleCaption}=await import('../supabase/functions/myspace-publish/core.ts');
  const item={url:'https://example.org/a?c=1&d=3',name:'A < B',shop:'X & Y',price:1200};
  for(const other of [{price:null},{price:'unknown'},{currency:'USD'}]){
    const text=productText('A&B','Текст',[item,{...item,...other}]);
    assert(!text.includes('Итого') && !text.includes('NaN'));
  }
  const text=productText('A&B','🧥'.repeat(2400),Array(20).fill(item));
  const parts=productParts(text,Array(11).fill({}));
  assert.deepEqual(parts.slice(0,2).map(p=>p.kind),['album','photo']);
  assert(parts.slice(2).every(p=>p.kind==='text' && visibleCaption(p.text).length<=4096 &&
    !p.text.includes('\uFFFD') && (p.text.match(/<a /g)||[]).length===(p.text.match(/<\/a>/g)||[]).length));
  const copy=parts.map(p=>p.text).join('');
  assert.equal(copy.match(/<a /g).length,20);
  assert.equal(copy.match(/🧥/gu).length,2400);
});

test('a second album timeout preserves confirmed part zero and never resends it',async()=>{
  const {send,ctx}=setup(60);
  const post=ctx.telegram;
  ctx.telegram=(...args)=>{if(ctx.posts.length===1)ctx.lost=true;return post(...args);};
  const {body}=await send();
  assert.equal((await send(body)).status,503);
  assert.equal(ctx.checkpoints.length,1);
  assert.equal(ctx.checkpoints[0].p_part,0);
  assert.equal(ctx.checkpoints[0].p_ids.length,10);
  assert.equal(ctx.failure,'uncertain');
  assert.equal((await send(body)).status,409);
  assert.equal(ctx.posts.length,2);
});

const denial={ok:false,error_code:429,description:'Too Many Requests',parameters:{retry_after:10}};
function partial(fault){
  const fixture=setup(33), {ctx}=fixture;
  const row={status:'draft',message_ids:[],next_part:0};
  const trace=[], transport=ctx.telegram;
  let clock=Date.parse('2026-12-17T10:00:00Z'), probe, writes=0, calls=0;
  ctx.db=async()=>[structuredClone(row)];
  ctx.telegram=async(endpoint,init)=>{
    const event={method:endpoint.split('/').pop(),part:row.next_part};
    trace.push(event);
    if(++calls===2 && fault){
      event.fault=true;
      return fault();
    }
    const response=await transport(endpoint,init);
    const messages=(await response.clone().json()).result;
    event.ids=[messages].flat().map(x=>x.message_id);
    return response;
  };
  ctx.rpc=async(name,p)=>{
    const resume=row.status==='failed' && clock>=Date.parse(row.select_retry_at) && p.p_revision===row.revision;
    if(name==='ms_select_check'){
      if(row.status!=='draft'&&!resume)return {error:'already_claimed'};
      if(!p.p_probe){probe=crypto.randomUUID();return {probe,confirmed:false};}
      return {probe,confirmed:probe===p.p_probe};
    }
    if(name==='ms_select_claim'){
      if(!probe || p.p_probe!==probe || (row.status!=='draft' &&
        (!resume || p.p_resume!==row.select_retry_at)))return {error:'already_claimed'};
      if(resume)assert.deepEqual(p.p_parts,row.plan);
      probe=null;
      Object.assign(row,{status:'publishing',revision:p.p_revision,attempt_id:crypto.randomUUID(),plan:p.p_parts});
      return {attempt_id:row.attempt_id,next_part:row.next_part,message_ids:[...row.message_ids]};
    }
    assert.equal(p.p_attempt,row.attempt_id);
    if(name==='ms_select_rate_limit'){
      assert.equal(p.p_part,row.next_part);
      assert.equal(p.p_seconds,10);
      row.status='failed';row.error_code='telegram_429';
      row.select_retry_at=new Date(clock+1000*p.p_seconds).toISOString();
      trace.push({part:p.p_part,retry_at:row.select_retry_at,status:row.error_code});
      return row.select_retry_at;
    }
    if(name==='ms_ep_fail'){
      row.status=p.p_status;
      return;
    }
    assert.equal(name,'ms_ep_checkpoint');
    const receipt={checkpoint:p.p_part,ids:p.p_ids};
    trace.push(receipt);
    if(p.p_part===1 && ctx.lostReceipt)throw Error('receipt unavailable');
    if(p.p_part===row.next_part){
      row.message_ids.push(...p.p_ids);
      row.next_part++;
      ctx.checkpoints.push(p);
      if(row.next_part===row.plan.length)row.status='published';
    }else assert.deepEqual(ctx.checkpoints[p.p_part],p);
    if(p.p_part===1 && ctx.lostAck && ++writes<3)throw Error('ack lost');
    return {ok:true,status:row.status,next_part:row.next_part,message_ids:[...row.message_ids]};
  };
  return {...fixture,row,advance:()=>{clock+=10000;},trace,methods:()=>trace.filter(e=>e.method).map(e=>e.method),
    record:scenario=>{
      if(process.env.SELECT_RETRY_EVIDENCE)appendFileSync(process.env.SELECT_RETRY_EVIDENCE,
        JSON.stringify({scenario,trace,status:row.status,next_part:row.next_part,ids:row.message_ids})+'\n');
    }};
}

test('11 products, explicit rejection, new confirmation, same plan, concurrent resumes skip the album',async()=>{
  const {send,row,methods,advance,grant,record}=partial(()=>Response.json(denial,{status:429}));
  const preview=(await send()).body;
  assert.equal(preview.photos.length,11);
  const retry=(await send(preview)).body;
  assert.equal(retry.status,'retryable');
  assert.equal(retry.next_part,1);
  assert.equal(row.message_ids.length,10);
  assert.deepEqual((await send(null,{action:'select_status'})).body,retry);
  const resume={resume:retry.retry_at};
  assert.equal((await send(preview,resume)).status,409);
  advance();
  const renewed=(await send()).body;
  assert.equal(renewed.digest,preview.digest);
  assert.equal(renewed.retry_at,retry.retry_at);
  assert.equal((await send(renewed)).status,409);
  assert.equal((await send(renewed,{...resume,confirm:false})).status,403);
  assert.equal((await send(renewed,{...resume,digest:hash('changed')})).status,403);
  grant.sources[shop].publication=false;
  assert.equal((await send(renewed,resume)).status,403);
  grant.sources[shop].publication=true;
  assert.deepEqual(methods(),['sendMediaGroup','sendPhoto']);
  const pair=await Promise.all([send(renewed,resume),send(renewed,resume)]);
  assert.deepEqual(pair.map(r=>r.status).sort(),[200,409]);
  assert.equal(row.status,'published');
  assert.equal(row.message_ids.length,12);
  assert.equal((await send(renewed,resume)).status,409);
  assert.deepEqual(methods(),['sendMediaGroup','sendPhoto','sendPhoto','sendMessage']);
  record('A');
});

test('unknown after album remains locked, including inconsistent and malformed rate limits',async()=>{
  for(const [i,fault] of [
    ()=>{throw Error('timeout');},()=>{throw Error('connection reset');},
    ()=>new Response('{',{status:429}),()=>Response.json(denial,{status:503}),
    ()=>Response.json({...denial,error_code:400},{status:429}),
    ()=>Response.json({...denial,result:{}},{status:429}),
    ()=>Response.json({...denial,parameters:{}},{status:429}),
    ()=>Response.json({...denial,parameters:{retry_after:0}},{status:429}),
    ()=>Response.json({...denial,parameters:{retry_after:'5'}},{status:429}),
    ()=>Response.json({ok:false},{status:400})
  ].entries()){
    const {row,methods,send,advance,record}=partial(fault);
    const preview=(await send()).body;
    assert.equal((await send(preview)).status,503);
    assert.equal(row.status,'uncertain');
    assert.equal(row.message_ids.length,10);
    advance();
    assert.equal((await send(preview,{resume:new Date().toISOString()})).status,409);
    assert.deepEqual(methods(),['sendMediaGroup','sendPhoto']);
    if(!i)record('B');
  }
});

test('retry only the exact receipt after delivery, lock on unrecoverable loss',async()=>{
  for(const lost of [false,true]){
    const {ctx,send,row,methods,trace,record}=partial();
    ctx.lostAck=!lost;ctx.lostReceipt=lost;
    const preview=(await send()).body;
    assert.equal((await send(preview)).status,lost?503:200);
    assert.equal(row.status,lost?'uncertain':'published');
    assert.equal((await send(preview)).status,409);
    assert.deepEqual(methods(),lost?['sendMediaGroup','sendPhoto']:['sendMediaGroup','sendPhoto','sendMessage']);
    assert.equal(trace.filter(e=>e.checkpoint===1).length,3);
    assert.equal(row.message_ids.length,lost?10:12);
    record(lost?'C-lost':'C-ack');
  }
});
