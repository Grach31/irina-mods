import {test} from 'node:test';
import assert from 'node:assert/strict';

const host='x'.repeat(20)+'.supabase.co',origin='https://'+host;
const expires=Math.floor(Date.now()/1000)+3600;
const token=role=>'eyJtest.'+Buffer.from(JSON.stringify({iss:origin+'/auth/v1',role,
  sub:'alice',select_node:'node',exp:expires})).toString('base64url')+'.synthetic';
const config={version:2,enabled:true,node:'node',subject:'alice',namespace:'select-private',
  expires,host,publishable:'sb_publishable_'+'x'.repeat(24),token:token('select_p')};
const user={id:'alice',is_anonymous:false,app_metadata:{select_channel:'v2'}};

test('myspace-pwa Deno handler keeps Select separate from general access',async t=>{
  const saved=globalThis.Deno;
  let handler,current,auth=user,role='alice',calls=[];
  globalThis.Deno={serve:fn=>{handler=fn;},env:{get:k=>{
    assert.ok(['MYSPACE_SELECT_V2','SUPABASE_URL'].includes(k));
    return k==='SUPABASE_URL'?origin:JSON.stringify(current);
  }}};
  const session='eyJtest.alice.synthetic';
  t.after(()=>{if(saved)globalThis.Deno=saved;else delete globalThis.Deno;});
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    calls.push(options.method);
    assert.equal(options.redirect,'error');
    assert.equal(options.headers.apikey,config.publishable);
    if(url===origin+'/auth/v1/user'){
      assert.equal(options.headers.Authorization,'Bearer '+session);
      return Response.json(auth);
    }
    assert.equal(url,origin+'/rest/v1/rpc/select_p_v2');
    assert.equal(options.headers.Authorization,'Bearer '+config.token);
    const {q}=JSON.parse(options.body);
    assert.deepEqual(q,{uid:'alice',node:'node',namespace:'select-private',op:'subject'});
    return Response.json({...q,value:role});
  });
  await import('../../../supabase/functions/myspace-pwa/index.ts');
  async function profile(){
    calls=[];
    return handler(new Request('https://local.invalid/?select=profile',
      {method:'POST',headers:{authorization:'Bearer '+session}}));
  }

  await t.test('missing, disabled, wrong role, foreign node, pilot or expired config has no fetch',async()=>{
    for(const override of [null,{enabled:false},{node:'other'},{subject:'bob'},{token:token('select_w')},
          {expires:1},{namespace:'select-pilot'},{version:1},{host:'other.invalid'},{publishable:''}]){
      current=override&&{...config,...override};
      const response=await profile();
      assert.equal(response.status,403);
      assert.deepEqual(await response.json(),{error:'select_disabled'});
      assert.deepEqual(calls,[]);
    }
  });
  current=config;
  await t.test('unrelated, anonymous and unassigned users cannot reach RPC',async()=>{
    for(const override of [{id:'bob'},{is_anonymous:true},{app_metadata:{},user_metadata:user.app_metadata}]){
      auth={...user,...override};
      assert.equal((await profile()).status,403);
      assert.deepEqual(calls,['GET']);
    }
  });
  await t.test('oversize Auth response does not reach SQL',async()=>{
    auth={...user,extra:'x'.repeat(65536)};
    assert.equal((await profile()).status,403);
    assert.deepEqual(calls,['GET']);
  });
  auth=user;
  await t.test('denied subject and revocation before response fail closed',async()=>{
    role='bob';
    assert.equal((await profile()).status,403);
    assert.deepEqual(calls,['GET','POST']);
    role='alice';
    const ok=await profile();
    assert.equal(ok.status,200);
    assert.deepEqual(calls,['GET','POST','GET','POST']);
    const data=await ok.json();
    assert.deepEqual(Object.keys(data).sort(),['channel','offline','scope']);
    assert.equal(data.offline,false);
    assert.equal(ok.headers.get('cache-control'),'no-store');
    t.mock.method(globalThis,'fetch',async(url,options)=>{
      if(options.method==='POST')return Response.json({...JSON.parse(options.body).q,value:'alice'});
      const result=auth;
      auth={...user,id:'bob'};
      return Response.json(result);
    });
    assert.equal((await profile()).status,403);
  });
});
