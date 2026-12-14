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
