import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {handleSelect,inspectText,owner} from '../supabase/functions/myspace-publish/select-publish.mjs';

const hash=s=>createHash('sha256').update(s).digest('hex');
const now=Math.floor(Date.now()/1000);
const url='https://shop.example.org/p/one';
function setup(){
  const m={request_id:'a'.repeat(32),index:0,url,request_sha256:hash('packet'),source_sha256:hash('snapshot'),
    recipient:hash('["select-profile","myspace"]'),version:'select_card_v3',observed:now,expires:now+600,
    publication_allowed:false,title:'Сумка',body:'Я бы носила эту сумку с пальто.',
    price_source:{kind:'catalog',generated:now-8640000,live:false,sha256:hash('snapshot')},
    facts:{url,kind:'product',name:'Сумка',price:'240',currency:'USD'},photos:[{jpeg:'private-image'}]};
  const raw=JSON.stringify(m);
  const grant={account:owner,subject:'myspace',owner:true,until:m.expires,expires:m.expires*1000,
    card:async()=>raw,copy:async()=>({revision:1,title:'Новая сумка',body:'Я бы добавила шарф.'})};
  const b={id:m.request_id,index:0,fingerprint:hash(raw),revision:1,action:'select_preview'};
  const c={hash,verify:async()=>grant,db:async()=>[],approval:()=>c.decision,
    credentials:async()=>({token:'test-only',channel:'@stamboi'}),posts:[],calls:[],
    rpc:async(name,params)=>{
      c.calls.push(name);
      if(name==='ms_select_claim'){
        if(c.claimed)return {error:'already_claimed'};
        c.claimed=params;
        return {attempt_id:'one'};
      }
      if(name==='ms_ep_checkpoint'){
        if(c.failCheckpoint)throw Error('timeout');
        return {ok:true,status:'published'};
      }
      assert.equal(name,'ms_ep_fail');
      assert.equal(params.p_status,'uncertain');
    },
    telegram:async(_,init)=>{
      c.posts.push(JSON.parse(init.body));
      if(c.lost)throw Error('lost');
      return Response.json({ok:true,result:{message_id:7}});
    }};
  const send=()=>handleSelect(b,c,'880098519');
  async function approve(){
    const approved=await inspectText(b,c);
    c.decision={digest:approved.digest,channel:approved.channel,text:true,sources:true,inspected:true,expires:now+60};
    const preview=await send();
    assert.equal(preview.status,200);
    assert.equal(c.posts.length,0);
    Object.assign(b,{action:'select_publish',confirm:true,digest:preview.body.digest,channel:approved.channel});
    return preview.body;
  }
  return {grant,c,b,send,approve};
}

test('Select text requires independent exact approval, owner, moderator, destination and confirmation',async()=>{
  for(const field of ['role','owner','destination','approval','confirm','facts','revision','expiry']){
    const {grant,c,b,send,approve}=setup();
    assert.equal((await send()).status,403);
    await approve();
    if(field==='owner')grant.owner=false;
    if(field==='destination')b.channel='other';
    if(field==='approval')c.decision.sources=false;
    if(field==='confirm')delete b.confirm;
    if(field==='facts')grant.card=async()=>'{}';
    if(field==='revision')b.revision++;
    if(field==='expiry')grant.until=now-1;
    const r=field==='role'?await handleSelect(b,c,'other'):await send();
    assert.equal(r.status,403,field);
    assert.equal(c.posts.length,0);
    assert.equal(c.calls.length,0);
  }
});
test('Select rebuilds facts outside edits, stores one claim and never posts private photos',async()=>{
  const {c,send,approve}=setup();
  const preview=await approve();
  const results=await Promise.all([send(),send()]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  assert.equal(c.posts.length,1);
  assert.equal(c.posts[0].text,preview.text);
  assert.equal(c.posts[0].chat_id,'@stamboi');
  assert.match(preview.text,/Новая сумка[\s\S]+240 USD[\s\S]+каталогу[\s\S]+не проверялись/);
  assert.ok(preview.text.endsWith(url));
  assert.doesNotMatch(JSON.stringify(c.posts),/private-image/);
});
test('Select ambiguous Telegram outcome or lost database acknowledgement never retries POST',async()=>{
  for (const mode of ['lost','failCheckpoint']){
    const {c,send,approve}=setup();
    await approve();
    c[mode]=true;
    assert.equal((await send()).status,503);
    assert.equal((await send()).status,409);
    assert.equal(c.posts.length,1);
    assert.equal(c.calls.filter(x=>x==='ms_ep_checkpoint').length,mode==='lost'?0:3);
    assert.ok(c.calls.includes('ms_ep_fail'));
  }
});

test('Select rejection closes a previously approved preview without any Telegram request',async()=>{
  const {c,b,send,approve}=setup();
  await approve();
  const ledger=new Map();
  c.rpc=async(name,{p_id})=>{
    if(ledger.has(p_id))return {error:'already_claimed'};
    assert.equal(name,'ms_ep_reject');
    ledger.set(p_id,'rejected');
    return {status:'rejected'};
  };
  const rejected=await handleSelect({...b,action:'select_reject'},c,'880098519');
  assert.equal(rejected.body.status,'rejected');
  assert.equal((await send()).status,409);
  assert.equal((await send()).status,409);
  assert.equal(c.posts.length,0);
});

test('Private Select rejection needs the exact readable card and owner, not publication approval',async()=>{
  const {c,b,grant,send}=setup();
  let state='draft';
  c.db=async()=>state==='draft'?[]:[{status:state}];
  c.rpc=async(name,args)=>{
    assert.equal(name,'ms_ep_reject');assert.equal(args.p_space,'select');
    assert.equal(args.p_id,b.id+'-'+b.index);assert.equal(args.p_revision,b.fingerprint);
    state='rejected';return {status:state};
  };
  Object.assign(b,{action:'select_status'});
  assert.equal((await send()).body.status,'draft');
  b.action='select_reject';
  assert.equal((await send()).status,403);
  b.confirm=true;grant.owner=false;
  assert.equal((await send()).status,403);
  grant.owner=true;
  assert.equal((await send()).body.status,'rejected');
  b.action='select_status';assert.equal((await send()).body.status,'rejected');
  assert.equal(c.posts.length,0);
});
