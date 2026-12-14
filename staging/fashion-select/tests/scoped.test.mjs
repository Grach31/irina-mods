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
