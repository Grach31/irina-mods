// Dedicated subprocess, loopback over stdio. No credentials or external fetch.
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
const lines=createInterface({input:process.stdin})[Symbol.asyncIterator]();
const recv=async()=>JSON.parse((await lines.next()).value);
const {cfg,users}=await recv();
const origin='https://'+cfg.host;
let handler;
globalThis.Deno={serve:fn=>handler=fn,env:{get:k=>{
  if(k==='MYSPACE_SELECT_V2')return JSON.stringify(cfg);
  if(k==='SUPABASE_URL')return origin;
  if(k==='SUPABASE_SERVICE_ROLE_KEY')return 'isolated';
  throw Error('forbidden');
}}};
globalThis.fetch=async(url,o)=>{
  const id=o.headers.Authorization.split('.')[1];
  if(url===origin+'/rest/v1/stambo_pwa_sessions'){
    assert(o.headers.apikey==='isolated'&&o.method==='POST');
    return Response.json({});
  }
  assert(o.headers.apikey===cfg.publishable||o.headers.apikey==='isolated');
  if(url===origin+'/auth/v1/user')return Response.json(users[id]||{}, {status:users[id]?200:403});
  assert.equal(url,origin+'/rest/v1/rpc/select_facts_v2');
  assert.equal(o.headers.apikey,cfg.publishable);
  console.log(JSON.stringify({bearer:o.headers.Authorization.slice(7),query:JSON.parse(o.body).q}));
  return Response.json(await recv());
};
await import(pathToFileURL(resolve('supabase/functions/myspace-pwa/index.ts')));
while(true){
  const cmd=await recv();
  if(cmd.stop)break;
  const response=await handler(new Request('https://local.invalid/'+(cmd.action?'?select='+cmd.action:''),
    {method:'POST',headers:{Authorization:cmd.auth||''},body:cmd.body||''}));
  console.log(JSON.stringify({status:response.status,data:await response.json()}));
}
process.exit(0);
