import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import {createPrivateHistoryReader,validateHistoryManifest} from '../miniapp/private-history.mjs';

if(!globalThis.crypto)globalThis.crypto=webcrypto;
const network=fs.readFileSync(new URL('../miniapp/network.js',import.meta.url),'utf8');
const {msDeadline:deadline}=vm.runInNewContext(network+'\n;({msDeadline})',{AbortController,DOMException,setTimeout,clearTimeout});
const photo=fs.readFileSync(new URL('./fixtures/history/history-original.jpg',import.meta.url));
const manifest=JSON.parse(fs.readFileSync(new URL('./fixtures/history/history-manifest.json',import.meta.url),'utf8'));

function fake({deny=false,repeat=false,alterImage=false,alterManifest=null}={}){
 const objects=new Map();
 objects.set('history/'+manifest.id+'/manifest.json',new Blob([JSON.stringify(alterManifest||manifest)],{type:'application/json'}));
 objects.set(manifest.original_object,new Blob([alterImage?Uint8Array.of(255,216,255,1):photo],{type:'image/jpeg'}));
 const store={
  async list(prefix){
   if(deny)return {error:{message:'permission denied'}};
   if(prefix==='history'){const row={name:manifest.id};return {data:repeat?[row,row]:[row]}}
   return {data:[...objects.keys()].filter(path=>path.startsWith(prefix+'/')).map(path=>({name:path.slice(prefix.length+1)}))};
  },
  async download(path,_options,{cache}){assert.equal(cache,'no-store');return objects.has(path)?{data:objects.get(path)}:{error:{message:'missing'}}}
 };
 const client={storage:{from(name){assert.equal(name,'myspace-moda-drafts');return store}}};
 return {objects,client};
}

test('owner reads the private history card and the exact original photo',async()=>{
 const s=fake(),reader=createPrivateHistoryReader(s.client,deadline),[row]=await reader.load();
 assert.equal(row.privatePreview,true);assert.equal(row.id,manifest.id);
 assert.equal(row.privateOriginal.hash,manifest.original_sha256);
 assert.equal(row.photos[0].url,manifest.photos[0].url);
 const handle=await reader.photo(row);
 assert.equal(handle.blob.size,photo.length);
 assert.match(handle.url,/^blob:/);
 assert.ok((await fetch(handle.url)).ok);
 reader.close();await assert.rejects(fetch(handle.url));
});

test('a missing JPEG keeps the verified manifest available for rejection only',async()=>{
 const s=fake(),reader=createPrivateHistoryReader(s.client,deadline);
 s.objects.delete(manifest.original_object);
 const [row]=await reader.load();
 assert.equal(row.id,manifest.id);
 assert.match(row.revision,/^[0-9a-f]{64}$/);
 await assert.rejects(reader.photo(row),/unavailable/);
 reader.close();
});

test('a private copy can cite a file declaration without asserting verified rights',async()=>{
 const record='https://commons.wikimedia.org/wiki/File:Dress.jpg';
 const item=structuredClone(manifest);
 item.rights_verified=false;
 delete item.license;
 item.photos=[{...item.photos[0],source_url:record,url:'https://upload.wikimedia.org/wikipedia/commons/a/ab/Dress.jpg'}];
 delete item.photos[0].license;
 item.private_use_basis={template:'Copyrighted free use',record,revision:123};
 const reader=createPrivateHistoryReader(fake({alterManifest:item}).client,deadline);
 try{
  const [row]=await reader.load();
  assert.equal(row.rights_verified,false);
  assert.deepEqual(row.private_use_basis,item.private_use_basis);
  assert.equal((await reader.photo(row)).blob.size,photo.length);
 }finally{reader.close()}
 for(const field of ['rights_verified','private_use_basis','credit','photographer'])delete item[field];
 delete item.photos[0].credit;
 assert.equal(validateHistoryManifest(item,item.id).hash,item.original_sha256);
});

test('the original can be shown when source metadata is missing or unsafe to render',async()=>{
 const item={...manifest,source_url:'javascript:alert(1)',archive:null,archive_id:null};
 for(const photos of [[],[{source_url:'http://archive.example/item'}]]){
  const reader=createPrivateHistoryReader(fake({alterManifest:{...item,photos}}).client,deadline);
  try{
   const [row]=await reader.load();
   assert.equal(row.source_url,undefined);
   assert.equal(row.photos.length,1);
   assert.equal(row.photos[0].source_url,undefined);
   assert.equal((await reader.photo(row)).blob.size,photo.length);
  }finally{reader.close()}
 }
});

test('a stranger without bucket policy sees no private history card',async()=>{
 const s=fake({deny:true}),reader=createPrivateHistoryReader(s.client,deadline);
 await assert.rejects(reader.load(),/Private history unavailable/);
 reader.close();
});

test('an altered original photo is rejected by SHA-256 before display',async()=>{
 const s=fake({alterImage:true}),reader=createPrivateHistoryReader(s.client,deadline),[row]=await reader.load();
 await assert.rejects(reader.photo(row),/checksum mismatch/);
 reader.close();
});

test('the committed manifest matches the owner reader contract',()=>{
 const original=validateHistoryManifest(manifest,manifest.id);
 assert.equal(original.hash,manifest.original_sha256);
 assert.equal(original.bytes,photo.length);
 assert.equal(manifest.mode,'private_history');
 assert.equal(manifest.publication_allowed,false);
 assert.equal(manifest.publication_status,'unpublished');
});

test('publication, mode and path substitutions are refused',()=>{
 for(const bad of [
  {publication_allowed:true},
  {mode:'private_preview'},
  {original_object:'drafts/../../photo.jpg'},
  {original_object:'history/'+manifest.id+'/'+'a'.repeat(64)+'.jpg'},
  {year:0},{photos:null},
 ])assert.throws(()=>validateHistoryManifest({...manifest,...bad},manifest.id),/private history/);
});

test('the existing 1950s decade manifest passes the owner reader contract',()=>{
 const decade=JSON.parse(fs.readFileSync(new URL('./fixtures/history/history-decade-manifest.json',import.meta.url),'utf8'));
 const original=validateHistoryManifest(decade,decade.id);
 assert.equal(decade.event_date.precision,'decade');
 assert.equal(decade.event_date.start,'1950s');
 assert.equal(decade.period,'1950-е');
 assert.equal(decade.year,1950);
 assert.equal(original.hash,decade.original_sha256);
});

test('the existing 1950s decade card is read with its exact original',async()=>{
 const decade=JSON.parse(fs.readFileSync(new URL('./fixtures/history/history-decade-manifest.json',import.meta.url),'utf8'));
 const original=fs.readFileSync(new URL('./fixtures/history/history-decade.jpg',import.meta.url));
 const objects=new Map([
  ['history/'+decade.id+'/manifest.json',new Blob([JSON.stringify(decade)],{type:'application/json'})],
  [decade.original_object,new Blob([original],{type:'image/jpeg'})],
 ]);
 const store={
  async list(prefix){
   if(prefix==='history')return {data:[{name:decade.id}]};
   return {data:[...objects.keys()].filter(path=>path.startsWith(prefix+'/')).map(path=>({name:path.slice(prefix.length+1)}))};
  },
  async download(path,_options,{cache}){assert.equal(cache,'no-store');return objects.has(path)?{data:objects.get(path)}:{error:{message:'missing'}}}
 };
 const reader=createPrivateHistoryReader({storage:{from(name){assert.equal(name,'myspace-moda-drafts');return store}}},deadline);
 const [row]=await reader.load();
 assert.deepEqual(row.event_date,{start:'1950s',end:'1950s',precision:'decade'});
 assert.equal(row.period,'1950-е');
 const handle=await reader.photo(row);
 assert.equal(handle.blob.size,original.length);
 reader.close();
});

test('decade and approximate event dates are preserved for the owner reader',async()=>{
 const variants=[
  {start:'1950s',end:'1950s',precision:'decade'},
  {start:'early 1950s',end:'early 1950s',precision:'approx'},
  {start:'circa 1953',end:'circa 1953',precision:'approx'},
 ];
 for(const event_date of variants){
  const altered={...manifest,event_date};
  const reader=createPrivateHistoryReader(fake({alterManifest:altered}).client,deadline);
  const [row]=await reader.load();
  assert.deepEqual(row.event_date,event_date);
  reader.close();
 }
 for(const event_date of [
  {start:'1950s',end:'1950s',precision:'year'},
  {start:'1950',end:'1950s',precision:'decade'},
  {start:'early 1950s',end:'early 1950s',precision:'decade'},
  {start:'1950s',end:'1950s',precision:'invented'},
 ])assert.throws(()=>validateHistoryManifest({...manifest,event_date},manifest.id),/private history/);
});

test('duplicate folder rows do not duplicate the card',async()=>{
 const s=fake({repeat:true}),reader=createPrivateHistoryReader(s.client,deadline);
 const rows=await reader.load();
 assert.equal(rows.length,1);assert.equal(new Set(rows.map(row=>row.id)).size,1);
 reader.close();
});
