import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

test('only the owner can preview private history and read its publication state', async t => {
 const raw=readFileSync(new URL('./fixtures/history/history-decade-manifest.json',import.meta.url));
 const {id,original_object}=JSON.parse(raw);
 const photo=readFileSync(new URL('./fixtures/history/history-decade.jpg',import.meta.url));
 const history_revision=createHash('sha256').update(raw).digest('hex');
 const owner='a'.repeat(64),temporary='b'.repeat(64),worker='c'.repeat(64),serviceKey='fake-service-key';
 const expires_at='2099-12-31T23:59:59Z';
 const env={
  SUPABASE_URL:'https://test.supabase.invalid',
  SUPABASE_SERVICE_ROLE_KEY:serviceKey,
  MYSPACE_HISTORY_PUBLICATION_APPROVALS:JSON.stringify({[id]:history_revision}),
 };
 let serve,storageReads=0;
 t.mock.method(globalThis,'fetch',async (input,options) => {
  const url=new URL(input);
  assert.equal(url.origin,env.SUPABASE_URL);
  assert.equal(options.headers.Authorization,'Bearer '+serviceKey);
  const json=body=>Response.json(body);
  if(url.pathname.endsWith('/stambo_pwa_sessions')){
   const tokenHash=url.searchParams.get('token_hash').slice(3);
   const hash=token=>createHash('sha256').update(token).digest('hex');
   if(tokenHash===hash(owner))return json([{telegram_user_id:'880098519',expires_at}]);
   if(tokenHash===hash(temporary))return json([{telegram_user_id:'12345',expires_at}]);
   return json([]);
  }
  if(url.pathname.endsWith('/myspace_temporary_moderators'))return json([{expires_at}]);
  if(url.pathname.endsWith('/rpc/ms_notice_config'))return json({worker_token:worker});
  if(url.pathname.endsWith('/myspace_editorial_publications')){
   const privateFilter=url.searchParams.get('plan->0->>private_history');
   return json(privateFilter==='is.null'?[]:[{space:'history',source_id:id,status:'published',message_ids:[500]}]);
  }
  const storage='/storage/v1/object/authenticated/myspace-moda-drafts/';
  if(url.pathname.startsWith(storage))storageReads++;
  if(url.pathname===storage+'history/'+id+'/manifest.json')return new Response(raw);
  if(url.pathname===storage+original_object)return new Response(photo);
  assert.fail('Unexpected request: '+url.pathname);
 });
 globalThis.Deno={env:{get:key=>env[key]},serve:callback=>{serve=callback}};
 try {
  await import('../supabase/functions/myspace-publish/index.ts');
  const call=(session,action,fields={},headers={})=>serve(new Request('https://test.supabase.invalid/functions/v1/myspace-publish',{
   method:'POST',headers,body:JSON.stringify({session,action,id,space:'history',...fields}),
  }));
  for(const session of ['',temporary]){
   for(const action of ['editorial_preview','editorial_publish','editorial_status']){
    assert.equal((await call(session,action,{history_revision})).status,403);
   }
  }
  assert.equal((await call('', 'diagnostics',{history_revision},{Authorization:'Bearer '+worker})).status,403);
  assert.deepEqual(await (await call(temporary,'editorial_status')).json(),{status:'draft'});
  assert.deepEqual(await (await call(temporary,'editorial_list',{space:'',id:''})).json(),{items:[]});
  assert.equal(storageReads,0);
  assert.equal((await (await call(owner,'editorial_list',{space:'',id:''})).json()).items[0].status,'published');
  const preview=await call(owner,'editorial_preview',{history_revision});
  assert.equal(preview.status,200);
  assert.equal((await preview.json()).history_revision,history_revision);
  assert.equal(storageReads,2);
 } finally {
  delete globalThis.Deno;
 }
});
