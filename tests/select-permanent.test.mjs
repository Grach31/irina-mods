import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {handleSelect,owner} from '../supabase/functions/myspace-publish/select-publish.mjs';
import {currentCard,permanentAccount} from '../supabase/functions/myspace-pwa/select-access.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const now=Math.floor(Date.now()/1000), url='https://www.gate31.ru/product/bag';
const shop='gate31.ru', source='https://cdn.insales-shop.ru/images/products/1/211/3344/bag.jpg';
const profile=hash('["select-profile","myspace"]');
const fingerprint=hash('review');
const signed={review:fingerprint,photos:true,publication:true,expires:null};

function setup(count=1,change=()=>{}){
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
        return {ok:true,status:checkpoints.length===ctx.claim.p_parts.length?'published':'publishing'};
      }
      assert.equal(name,'ms_ep_fail');
      ctx.failure=params.p_status;
    },
    telegram:async(endpoint,init)=>{
      posts.push({endpoint,body:init.body});
      if(ctx.lost)throw Error('timeout');
      const group=endpoint.endsWith('/sendMediaGroup');
      const result=group?JSON.parse(init.body.get('media')).map((_,i)=>({message_id:i+1})):{message_id:123};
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
