import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {selectRequest, V2_BYTES} from '../../../supabase/functions/myspace-pwa/select.mjs';
import {encodeRequest} from '../client.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
const scope = hash(JSON.stringify(['select-profile','alice']));
const packet = {version:2,request_id:'a'.repeat(32),urls:['https://example.invalid/a?b=1&a=2'],wishes:'Точно'};
const raw = encodeRequest(packet);
const actor = {access:'select:own',offline:true,subject:'alice',expires:Date.now()+60000};
const request = (action,body,token='session') => new Request('https://local.invalid/?select='+action,
  {method:'POST',headers:{Authorization:'Bearer '+token},body});

test('disabled handler never invokes auth or a general PWA exchange', async()=>{
  assert.equal((await selectRequest(request('submit',raw),{})).status,403);
  let calls=0;
  assert.equal((await selectRequest(request('owner'),{},()=>{calls++})).status,403);
  assert.equal(calls,0);
});

test('server accepts only exact bytes, identity and clock are never package fields',async()=>{
  const records=[];
  const auth = async()=>({...actor,put:async(id,bytes)=>{
    records.push(new TextDecoder().decode(bytes));
    return {request_id:id,sha256:hash(bytes),scope,status:'submitted',token:'hidden'};
  }});
  for(const body of [raw+' ', JSON.stringify({...packet,subject:'bob'}), JSON.stringify({...packet,issued:0}),
      'a'.repeat(V2_BYTES+1),JSON.stringify({...packet,urls:Array(21).fill(packet.urls[0])})])
    assert.equal((await selectRequest(request('submit',body),{},auth)).status,409);
  const answer=await (await selectRequest(request('submit',raw),{},auth)).json();
  assert.equal(answer.sha256,hash(raw));
  assert.deepEqual(records,[raw]);
  assert.ok(!('token' in answer));
});

test('expired, missing, unrelated and changed grants cannot read or confirm',async()=>{
  for(const bad of [null,{...actor,access:'moderate'},{...actor,expires:Date.now()-1}])
    assert.equal((await selectRequest(request('profile'),{},async()=>bad)).status,403);
  let calls=0;
  const changed=async()=> ++calls===1 ? actor : {...actor,subject:'bob'};
  assert.equal((await selectRequest(request('profile'),{},changed)).status,403);
  const other=async()=>({...actor,read:async()=>({scope,offline:true,groups:[{scope:'bob',rows:[]}]})});
  assert.equal((await selectRequest(request('history'),{},other)).status,409);
});

test('a live projection must refuse fixture receipts and drafts',async()=>{
  const auth=async()=>({...actor,offline:false,read:async()=>({scope,offline:false,
    groups:[{scope,rows:[{status:'fixture_confirmed',draft:{}}]}]})});
  assert.equal((await selectRequest(request('history'),{},auth)).status,409);
});

test('server expiry is immutable and pending pages rotate independently with a finite retry budget', async()=>{
  const {dispatch} = await import('./scoped-peer.mjs');
  const submit = (body,now,uid='alice',action='submit') =>
    dispatch({op:'request',action,body,now,auth:'Bearer '+uid});
  const list = (now,uid='alice',limit=4) => dispatch({op:'list',pending:true,uid,now,limit});
  const {data} = await submit(raw,10);
  const [path] = await list(10);
  const initial = await dispatch({op:'read',path,now:10});
  assert.equal(initial.issued,10);
  assert.equal(initial.expires,310);
  const receipt = {input_path:path,sha256:data.sha256,request_id:data.request_id,
    status:'queued',job_id:'a'.repeat(64),offline:true};
  const ack = now => dispatch({op:'ack',uid:'alice',path,now,receipt});
  await assert.rejects(ack(11), /lost/);
  const saved = await submit(raw,12,'alice','receipt');
  assert.equal(saved.data.job_id,receipt.job_id);
  assert.deepEqual(await submit(raw,310),saved);
  await assert.rejects(ack(310), /refused/);
  assert.deepEqual(await list(310),[]);
  assert.deepEqual(await dispatch({op:'read',path,now:311}),initial);
  assert.deepEqual(await submit(raw,311,'alice','receipt'),saved);

  const expected=[];
  for(const ch of 'bcdef0'){
    const id=ch.repeat(32);
    assert.equal((await submit(encodeRequest({...packet,request_id:id}),312)).status,200);
    expected.push('select-input/alice/'+id+'.json');
  }
  await submit(raw,312,'bob');
  await assert.rejects(list(313,'alice',5), /refused/);
  const pages=[];
  for(let i=0;i<7;i++)pages.push(await list(313+i));
  assert.deepEqual(pages[0],expected.slice(0,4));
  assert.deepEqual(pages[1],[...expected.slice(4),...expected.slice(0,2)]);
  assert.deepEqual(pages.flat(),[...expected,...expected,...expected]);
  assert.deepEqual(pages.at(-1),[]);
  assert.deepEqual(await list(321,'bob'),[path.replace('/alice/','/bob/')]);
  assert.equal(await dispatch({op:'count'}),8);
});

test('an unacknowledged expiry is terminal, including receipt and exact duplicate submit',async()=>{
  const {dispatch}=await import('./scoped-peer.mjs?expiry');
  const body=encodeRequest({...packet,request_id:'9'.repeat(32)});
  const call=(action,now)=>dispatch({op:'request',action,body,now,auth:'Bearer bob'});
  const first=(await call('submit',400)).data;
  assert.equal(first.status,'submitted');
  assert.equal((await call('receipt',699)).data.status,'submitted');
  const expired=(await call('receipt',700)).data;
  assert.deepEqual(expired,{...first,status:'expired',job_id:null});
  assert.deepEqual((await call('submit',701)).data,expired);
  assert.deepEqual(await dispatch({op:'list',pending:true,uid:'bob',now:702,limit:4}),[]);
});

test('private read requires a verified recipient grant, immutable packet binding and unexpired display', async()=>{
  const id = packet.request_id, url = packet.urls[0];
  const digest = value => hash(JSON.stringify(value));
  const group_id = digest(['my_space/fashion_select','select-input/alice/'+id+'.json','select_moda']);
  const card_id = digest([group_id,0]);
  const check = async (overrides,authorizeDraft) => {
    const m = {version:'select_private_v1',offline:false,recipient:scope,mode:'private_fashion_select',
      format:'select_moda',group_id,card_id,index:0,url,facts:{url},destination:'select-private/'+digest('alice'),
      request_sha256:hash(raw),publication_status:'unpublished',publication_allowed:false,storage_allowed:true,observed:0,
      rights:{private_copy:true,private_display:true,transfer:false,publish:false},
      photos:[{owner:url,local_only:false},{owner:url,local_only:false}],expires:Math.floor(Date.now()/1000)+60,...overrides};
    const body = JSON.stringify({manifest:m}), manifest = JSON.stringify(m);
    const receipt = {version:'select_private_receipt_v1',card_id,offline:false,recipient:scope,
      request_sha256:m.request_sha256,sha256:hash(body),manifest_sha256:hash(manifest),expires:m.expires};
    const binding = digest([scope,id,0,card_id,receipt.sha256]);
    const rows = [{index:0,url,status:'private_confirmed',draft:{receipt,body,manifest,binding}}];
    const verify = async()=>({...actor,expires:Date.now()+60000,offline:false,authorizeDraft,
      read:async()=>({scope,offline:false,groups:[{scope,request_id:id,rows}]})});
    return selectRequest(request('history'),{},verify);
  };
  assert.equal((await check({})).status,409);
  for(const changes of [{offline:true},{recipient:'other'},{destination:'select-pilot/'+digest('alice')},
                        {version:'select_local_v1'},{publication_allowed:true},{storage_allowed:false},{card_id:'other'}])
    assert.equal((await check(changes,async()=>true)).status,409);
  for(const answer of [await check({},async()=>false),await check({expires:1},async()=>true)]){
    assert.equal(answer.status,200);
    const row=(await answer.json()).groups[0].rows[0];
    assert.equal(row.reason,'media_denied');
    assert.equal(row.draft,undefined);
  }
});

test('by-link facts stay partial, subject-bound, verified, unexpired and photo-free',async()=>{
  const id = packet.request_id, url = packet.urls[0];
  const digest = value => hash(JSON.stringify(value));
  const read = async (change,authorizeDraft) => {
    const m = {version:'select_link_facts_v1',offline:false,recipient:scope,index:0,url,facts:{url},
      destination:'select-private/'+digest('alice'),evidence:{by_link:true},accepted:false,request_sha256:hash(raw),
      publication_allowed:false,storage_allowed:false,status:'partial',reason:'photo_rights_unknown',observed:0,
      expires:Math.floor(Date.now()/1000)+60,...change};
    const body = JSON.stringify(m);
    const receipt = {version:m.version,offline:false,recipient:scope,request_sha256:hash(raw),sha256:hash(body),expires:m.expires};
    const binding = digest([scope,id,0,receipt.sha256]);
    const rows = [{index:0,url,status:'partial',reason:'photo_rights_unknown',draft:{receipt,body,binding,jpeg:null}}];
    return selectRequest(request('history'),{},async()=>({...actor,expires:Date.now()+60000,offline:false,authorizeDraft,
      read:async()=>({scope,offline:false,groups:[{scope,request_id:id,rows}]})}));
  };
  assert.equal((await read({})).status,409);
  for(const change of [{offline:true},{recipient:'other'},{accepted:true},{photos:[{}]},{storage_allowed:true},
    {publication_allowed:true},{destination:'select-pilot/'+digest('alice')},{request_sha256:hash('another')}])
    assert.equal((await read(change,async()=>true)).status,409);
  for(const response of [await read({},async()=>false),await read({expires:1},async()=>true)]){
    const row=(await response.json()).groups[0].rows[0];
    assert.equal(row.reason,'read_denied');
    assert.equal(row.draft,undefined);
  }
  assert.equal((await read({},async()=>true)).status,200);
});

test('shared card read checks digest, row, recipient and renewed authority',async()=>{
  const id='b'.repeat(32), url='https://example.org/product/linen';
  const subject='myspace', recipient=hash(JSON.stringify(['select-profile',subject]));
  const expires=Math.floor(Date.now()/1000)+120;
  const card={version:'select_card_v3',recipient,request_id:id,index:0,url,expires,
    facts:{url,kind:'product'},publication_allowed:false,photos:[]};
  const grant={...actor,offline:false,subject,expires:expires*1000};
  async function load(value,override={},after=grant){
    let reads=0;
    const body=JSON.stringify(value);
    const key={id,index:0,fingerprint:hash(body),...override};
    return selectRequest(request('card',JSON.stringify(key)),{},async()=>
      reads++===0 ? {...grant,card:async()=>body} : after);
  }
  assert.equal((await load(card)).status,200);
  assert.equal((await load(card,{fingerprint:'0'.repeat(64)})).status,409);
  assert.equal((await load(card,{index:1})).status,409);
  assert.equal((await load({...card,recipient:scope})).status,409);
  assert.equal((await load({...card,expires:0})).status,409);
  assert.equal((await load({...card,publication_allowed:true})).status,409);
  assert.equal((await load(card,{},null)).status,403);
  const ref={index:3,url:url+'-2',fingerprint:hash('piece')};
  const group={...card,version:'select_group_v4',request_sha256:hash('packet'),members:[ref]};
  assert.equal((await load(group)).status,200);
  for(const members of [[],[ref,ref],[{...ref,index:0}],[{...ref,url}],[{...ref,index:20}],
    [{...ref,fingerprint:'invalid'}],[ref,{...ref,index:2,url:url+'-3'}]])
    assert.equal((await load({...group,members})).status,409);
  const piece={...card,version:'select_piece_v4',request_sha256:hash('packet'),index:3,parent:0};
  assert.equal((await load(piece,{index:3})).status,200);
  for(const change of [{parent:3},{parent:1.5},{body:'copy'},{facts:{kind:'news',url}},{request_sha256:'bad'}])
    assert.equal((await load({...piece,...change},{index:3})).status,409);
});
