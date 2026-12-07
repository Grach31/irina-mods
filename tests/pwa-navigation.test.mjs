import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';

const source=readFileSync(new URL('../miniapp/sw.js',import.meta.url),'utf8');
const scope='https://pages.example/irina-mods/';

function worker(fetch,setTimer=setTimeout){
 const listeners=new Map();
 const self={registration:{scope},addEventListener:(type,fn)=>listeners.set(type,fn)};
 runInNewContext(source,{self,URL,Response,AbortController,fetch,setTimeout:setTimer,clearTimeout});
 return (url=scope+'?source=pwa',mode='navigate',method='GET')=>{
  let result;
  listeners.get('fetch')({request:{url,mode,method},respondWith:promise=>{result=promise}});
  return result;
 };
}

test('intercepts only GET navigation to the two app entry URLs',async()=>{
 const response=new Response('My Space');
 const navigate=worker(async()=>response);
 for(const url of [scope+'?source=pwa',scope+'index.html?space=fashion']){
  assert.equal(await navigate(url),response);
 }
 for(const url of [scope+'private-fashion.mjs',scope+'media/a.jpg','https://api.example/irina-mods/',scope+'../']){
  assert.equal(navigate(url),undefined);
 }
 assert.equal(navigate(scope,'cors'),undefined);
 assert.equal(navigate(scope,'navigate','POST'),undefined);
});

test('network and gateway failures show a self-contained retry page',async()=>{
 for(const failure of [async()=>{throw new TypeError('network')},...[502,503,504].map(status=>async()=>new Response(null,{status}))]){
  const response=await worker(failure)();
  assert.equal(response.status,503);
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.match(await response.text(),/location\.reload\(\).*Повторить/);
 }
 for(const status of [403,404]){
  const original=new Response(null,{status});
  assert.equal(await worker(async()=>original)(),original);
 }
});

test('aborts a stalled navigation and allows the next navigation to succeed',async()=>{
 let expire;
 const schedule=callback=>{expire=callback};
 const online=new Response('My Space');
 let stalled=true;
 const navigate=worker((_request,{signal})=>stalled
  ?new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)))
  :Promise.resolve(online),schedule);
 const first=navigate();expire();
 assert.equal((await first).status,503);
 stalled=false;
 assert.equal(await navigate(),online);
});
