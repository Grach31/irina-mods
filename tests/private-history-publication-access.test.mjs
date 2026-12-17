import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

test('only the owner can preview, read status or reject private history without the JPEG', async t => {
 const raw=readFileSync(new URL('./fixtures/history/history-decade-manifest.json',import.meta.url));
 const {id,original_object}=JSON.parse(raw);
 const photo=readFileSync(new URL('./fixtures/history/history-decade.jpg',import.meta.url));
 const history_revision=createHash('sha256').update(raw).digest('hex');
 const owner='a'.repeat(64),temporary='b'.repeat(64),worker='c'.repeat(64),serviceKey='fake-service-key';
 const expires_at='2099-12-31T23:59:59Z';
 const env={
  SUPABASE_URL:'https://test.supabase.invalid',
  SUPABASE_SERVICE_ROLE_KEY:serviceKey,
 };
 let serve,storageReads=0,photoStatus=200,manifestStatus=200,manifest=raw;
 let existing=[{space:'history',source_id:id,status:'published',message_ids:[500]}];
 const rejections=[];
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
  if(url.pathname.endsWith('/rpc/ms_ep_reject')){
   rejections.push(JSON.parse(options.body));
   return json({status:'rejected'});
  }
  if(url.pathname.endsWith('/myspace_editorial_publications')){
   const privateFilter=url.searchParams.get('plan->0->>private_history');
   return json(privateFilter==='is.null'?[]:existing);
  }
  const storage='/storage/v1/object/authenticated/myspace-moda-drafts/';
  if(url.pathname.startsWith(storage))storageReads++;
  if(url.pathname===storage+'history/'+id+'/manifest.json')return new Response(manifest,{status:manifestStatus});
  if(url.pathname===storage+original_object)return new Response(photo,{status:photoStatus});
  assert.fail('Unexpected request: '+url.pathname);
 });
 globalThis.Deno={env:{get:key=>env[key]},serve:callback=>{serve=callback}};
 try {
  await import('../supabase/functions/myspace-publish/index.ts');
  const call=(session,action,fields={},headers={})=>serve(new Request('https://test.supabase.invalid/functions/v1/myspace-publish',{
   method:'POST',headers,body:JSON.stringify({session,action,id,space:'history',...fields}),
  }));
  for(const session of ['',temporary]){
   for(const action of ['editorial_preview','editorial_publish','editorial_status','editorial_reject']){
    assert.equal((await call(session,action,{history_revision,confirm:true})).status,403);
   }
  }
  assert.equal((await call('', 'diagnostics',{history_revision},{Authorization:'Bearer '+worker})).status,403);
  assert.deepEqual(await (await call(temporary,'editorial_status')).json(),{status:'draft'});
  assert.deepEqual(await (await call(temporary,'editorial_list',{space:'',id:''})).json(),{items:[]});
  assert.equal(storageReads,0);
  assert.equal((await (await call(owner,'editorial_list',{space:'',id:''})).json()).items[0].status,'published');
  existing=[];
  const preview=await call(owner,'editorial_preview',{history_revision});
  assert.equal(preview.status,200);
  assert.equal((await preview.json()).history_revision,history_revision);
  assert.equal(storageReads,2);
  const reject=revision=>call(owner,'editorial_reject',{history_revision:revision,confirm:true});
  assert.equal((await call(owner,'editorial_reject',{history_revision})).status,403);
  assert.equal(storageReads,2);
  assert.equal((await (await reject('0'.repeat(64))).json()).error,'editorial_changed');
  manifest=Buffer.from(JSON.stringify({...JSON.parse(raw),original_object:'history/other/photo.jpg'}));
  assert.equal((await (await reject(createHash('sha256').update(manifest).digest('hex'))).json()).error,'editorial_changed');
  manifest=raw;
  for(manifestStatus of [403,404])assert.equal((await reject(history_revision)).status,409);
  manifestStatus=200;
  assert.equal(rejections.length,0);
  for(photoStatus of [404,403,200]){
   if(photoStatus!==200){
    for(const action of ['editorial_preview','editorial_publish']){
     const blocked=await call(owner,action,{history_revision,revision:history_revision});
     assert.equal((await blocked.json()).error,'media_download_failed');
    }
   }
   const before=storageReads;
   const response=await reject(history_revision);
   const body=await response.json();
   assert.equal(response.status,200,JSON.stringify({photoStatus,body,reads:storageReads-before}));
   assert.deepEqual(body,{status:'rejected'});
   assert.equal(storageReads-before,1);
   assert.deepEqual(rejections.at(-1),{p_space:'history',p_id:id,p_revision:history_revision,p_private_history:true});
  }
  assert.equal(rejections.length,3);
 } finally {
  delete globalThis.Deno;
 }
});
