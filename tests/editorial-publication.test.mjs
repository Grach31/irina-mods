import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {buildEditorial,handleEditorial,findsPhoto} from '../supabase/functions/myspace-publish/editorial.ts';
import {ownerPrivateFashion} from '../supabase/functions/myspace-publish/private-fashion-publish.ts';
import {loadPrivateHistory} from '../supabase/functions/myspace-publish/private-history-publish.ts';
import {downloadPublicationPhotos,visibleCaption} from '../supabase/functions/myspace-publish/core.ts';
const photo='https://brand.example/photo.jpg';
const news={id:'news-1',title:'Новая коллекция',summary:'Краткая выжимка.',why:'Почему это интересно.',source:'Издание',url:'https://source.example/article',image_url:photo,image_credit:'Бренд / Издание'};
const history={id:'history-1',title:'История моды',year:1947,period:'1940-е',description:'Полный исходный текст.',then:'Исходный абзац «Тогда».',now:'Исходный абзац «Сейчас».',photos:[{url:photo,caption:'Подпись к архивному фото',credit:'Музей',source_url:'https://museum.example/item'}]};
test('Fashion Daily requires a real photo and safely formats prepared summary and edited text',()=>{
 assert.throws(()=>buildEditorial('fashion',{...news,image_url:null}),/editorial_photo_required/);
 const p=buildEditorial('fashion',news,'Мой заголовок\n\nТекст <без HTML>');assert(p.html.includes('&lt;без HTML&gt;'));assert(p.html.includes(news.url));assert(p.plain.includes('Фото: Бренд'));assert.equal(p.parts.length,1);
});
test('Time Machine preserves every displayed original field, photograph, caption and source',()=>{
 const p=buildEditorial('history',history,'Ignore client rewrite');for(const s of [history.title,history.description,history.then,history.now,history.photos[0].caption,history.photos[0].credit])assert(p.plain.includes(s));assert(p.html.includes(history.photos[0].source_url));assert.deepEqual(p.photos,[photo]);assert(!p.plain.includes('Ignore client rewrite'));
});
test('long full text splits without truncation, broken HTML or surrogate pairs',()=>{
 const text='Очень длинный исходный текст 🤍 '.repeat(500);const p=buildEditorial('history',{...history,description:text});assert(p.parts.length>2);const chunks=p.parts.filter(x=>x.kind==='text').map(x=>visibleCaption(x.html));assert(chunks.join('').includes(text));for(const part of p.parts)assert(visibleCaption(part.html).length<=(part.kind==='media'?1024:4096));
});
function fixture({item=news,space='fashion',mode='ok',convertWebp,privateFashion,privateHistory,includePrivate=!!privateHistory}={}){
 let row=null,sendCount=0,photos=0,failedOnce=false,checkpoints=0;let photoTail=0;const sends=[],messages=[],uploaded=[];
 const response=(x,status=200)=>new Response(JSON.stringify(x),{status});
 const fetcher=async(url,opts={})=>{
  url=String(url);
  if(url.startsWith('https://brand.example/')||url.startsWith('https://basket-01.wbbasket.ru/')){
   if(space==='finds')assert.equal(opts.redirect,'error');photos++;if(mode==='image403'||(mode==='fallback'&&url===photo))return response({},403);if(mode==='webp'){const b=new Uint8Array(132);b.set(Buffer.from('RIFF'));b.set(Buffer.from('WEBP'),8);return new Response(b)}return new Response(new Uint8Array([255,216,255,...Array(197).fill(photoTail+(mode==='distinctAlbum'?Number(url.match(/(\d+)\.jpg$/)?.[1]||0):0))]))}
  if(url.includes('api.telegram.org/')){
   sendCount++;const method=url.split('/').at(-1);sends.push(method);
   if(method==='sendPhoto')uploaded.push(Buffer.from(await opts.body.get('photo').arrayBuffer()));
   if(method==='sendMessage')messages.push(JSON.parse(opts.body));
   if(method==='sendMessage'&&!failedOnce&&mode==='failSecond'){failedOnce=true;return response({ok:false,error_code:400,description:'Bad Request'},400)}
   if(method==='sendMessage'&&mode==='timeoutSecond')throw Error('network');
   return response({ok:true,result:method==='sendMediaGroup'?JSON.parse(opts.body.get('media')).map((_,i)=>({message_id:100+sendCount+i})):{message_id:100+sendCount}});
  }
  if(url.includes('.json?publish='))return response({items:[item]});
  throw Error('Unexpected '+url);
 };
 const rpc=async(name,p)=>{
  if(name==='ms_ep_reject'){
   if(row&&row.status!=='rejected')return {error:'rejection_not_available',status:row.status};
   row={status:'rejected',revision:p.p_revision,next_part:0,message_ids:[]};
   return {status:'rejected'};
  }
  if(name==='ms_ep_claim'){
   if(row?.status==='rejected')return {error:'rejected'};
   if(row&&['published','publishing','uncertain'].includes(row.status))return {error:{published:'already_published',publishing:'already_processing',uncertain:'delivery_unconfirmed'}[row.status]};
   if(row?.next_part>0&&row.revision!==p.p_revision)return {error:'partial_revision_changed'};
   row={...row,status:'publishing',revision:p.p_revision,plan:p.p_plan,next_part:row?.next_part||0,message_ids:row?.message_ids||[],attempt_id:'attempt'};return {ok:true,...row};
  }
  if(name==='ms_ep_checkpoint'){
   checkpoints++;if(mode==='checkpointFailure')throw Error('database');assert.equal(p.p_part,row.next_part);row.message_ids.push(...p.p_ids);row.next_part++;row.status=row.next_part===row.plan.length?'published':'publishing';return {ok:true,...row};
  }
  if(name==='ms_ep_fail'){row.status=p.p_status;return true}throw Error(name);
 };
 const c={fetcher,convertWebp,privateFashion,privateHistory,includePrivate,rpc,db:async()=>row?[row]:[],hash:async s=>createHash('sha256').update(s).digest('hex'),credentials:async()=>({token:'test-token',channel:'@stamboi'})};
 return {call:(action,extra={})=>handleEditorial({action,space,id:item.id,...extra},c),get:()=>({row,sendCount,sends,messages,photos,checkpoints,uploaded}),changePhoto:()=>photoTail++};
}
test('preview is read-only; publication needs its exact approved revision and blocks repeats',async()=>{
 const f=fixture();const p=await f.call('editorial_preview');assert.equal(f.get().sendCount,0);assert.equal(f.get().row,null);
 assert.equal((await f.call('editorial_publish',{revision:'outdated'})).body.error,'editorial_changed');assert.equal(f.get().sendCount,0);
 const sent=await f.call('editorial_publish',{revision:p.body.revision,text:p.body.text});assert.equal(sent.body.status,'published');assert.equal(f.get().sendCount,1);
 assert.equal((await f.call('editorial_publish',{revision:p.body.revision,text:p.body.text})).body.error,'already_published');assert.equal(f.get().sendCount,1);
});
test('a changed photo or inaccessible media cannot be sent under the old approval',async()=>{
 const f=fixture();const p=await f.call('editorial_preview');f.changePhoto();assert.equal((await f.call('editorial_publish',{revision:p.body.revision})).body.error,'editorial_changed');assert.equal(f.get().sendCount,0);
 const missing=fixture({mode:'image403'});assert.equal((await missing.call('editorial_preview')).body.error,'media_download_failed');assert.equal(missing.get().row,null);
});
function privateHistoryFixture({name='history-decade',mode,transform=()=>{}}={}){
 const read=ext=>readFileSync(new URL('./fixtures/history/'+name+ext,import.meta.url));
 const item=JSON.parse(read('-manifest.json'));
 const original=read(name==='history-decade'?'.jpg':'-original.jpg');
 transform(item);
 let manifest=Buffer.from(JSON.stringify(item)),photo=original;
 const revision=createHash('sha256').update(manifest).digest('hex');
 const requests=[];
 const privateHistory=(id,hash)=>loadPrivateHistory(id,hash,async path=>{
  requests.push(path);
  if(path==='history/'+item.id+'/manifest.json')return new Response(manifest);
  if(path===item.original_object)return new Response(photo);
  throw Error('Unexpected private object: '+path);
 });
 const catalogItem={...item,photos:[{...item.photos[0],url:'https://brand.example/archive.jpg'}]};
 const f=fixture({item:catalogItem,space:'history',mode,privateHistory});
 return {
  ...f,item,original,requests,revision,
  preview:()=>f.call('editorial_preview',{history_revision:revision}),
  publish:approved=>f.call('editorial_publish',{history_revision:revision,revision:approved}),
  changeManifest:()=>{manifest=Buffer.concat([manifest,Buffer.from('\n')])},
  changeOriginal:()=>{photo=Buffer.from(original);photo[photo.length-1]^=1},
 };
}
test('existing private Time Machine cards preserve copy and publish exactly the original JPEG after confirmation',async()=>{
 for(const name of ['history','history-decade']){
  const f=privateHistoryFixture({name}),p=await f.preview();
  assert.equal(p.status,200,JSON.stringify(p.body));
  assert.equal(p.body.history_revision,f.revision);
  assert.equal(p.body.photos.length,1);
  assert.match(p.body.photos[0],new RegExp(f.item.original_sha256));
  for(const copy of [f.item.title,f.item.period,f.item.description,f.item.then,f.item.now,f.item.photos[0].caption,f.item.photos[0].credit]){
   assert(p.body.plain.includes(copy));
  }
  for(const url of [f.item.source_url,f.item.photos[0].source_url,f.item.license,f.item.source_license].filter(Boolean)){
   assert(p.body.html.includes(new URL(url).href));
  }
  assert.equal(f.get().row,null);
  assert.equal(f.get().sendCount,0);
  assert.equal((await f.publish()).body.error,'editorial_changed');
  const concurrent=await Promise.all([f.publish(p.body.revision),f.publish(p.body.revision)]);
  const sent=concurrent.find(result=>result.body.status==='published');
  assert(concurrent.some(result=>['already_processing','already_published'].includes(result.body.error)));
  assert.equal(sent.body.url,'https://t.me/stamboi/101');
  assert.equal((await f.call('editorial_status')).body.status,'published');
  assert.equal((await f.publish(p.body.revision)).body.error,'already_published');
  // The legacy catalog route shares the same claim even when the story exists there too.
  const legacy=await f.call('editorial_preview');
  assert.equal(legacy.status,200);
  assert.equal((await f.call('editorial_publish',{revision:legacy.body.revision})).body.error,'already_published');
  assert.deepEqual(f.get().uploaded,[f.original]);
 }
});
test('private Time Machine previews and sends delivered cards without an editorial admission check',async()=>{
 const license='https://creativecommons.org/licenses/by-sa/4.0/';
 const cases=[
  {transform:m=>{
   m.rights_verified=false;
   m.private_use_basis={template:'CC BY-SA 4.0'};
   m.license=m.photos[0].license=license;
  },link:license},
  {transform:m=>{
   delete m.rights_verified;
   m.license=m.credit=m.source_credit=m.source_license=null;
   m.source_url='javascript:alert(1)';
   m.photos=[];
  }},
  {transform:m=>{
   m.license=m.photos[0].license='Лицензия источника';
   m.photos[0].credit=m.credit=null;
   m.photos[0].source_url='http://archive.example/item';
  },label:'Лицензия источника'},
 ];
 for(const {transform,link,label} of cases){
  const f=privateHistoryFixture({transform});
  const preview=await f.preview();
  assert.equal(preview.status,200);
  assert.deepEqual(f.requests,['history/'+f.item.id+'/manifest.json',f.item.original_object]);
  assert(!preview.body.html.includes('href="javascript:')&&!preview.body.html.includes('href="http:'));
  if(link)assert(preview.body.html.includes(link));
  if(label)assert(preview.body.plain.includes(label));
  assert.equal(f.get().row,null);
  assert.equal(f.get().sendCount,0);
  assert.equal((await f.publish(preview.body.revision)).body.status,'published');
  assert.deepEqual(f.get().uploaded,[f.original]);
 }
});
test('private Time Machine refuses an original outside the story path before reading it',async()=>{
 const f=privateHistoryFixture({transform:m=>{m.original_object='drafts/another-owner/private.jpg'}});
 assert.equal((await f.preview()).body.error,'editorial_changed');
 assert.equal(f.requests.length,1);
 assert.equal(f.get().row,null);
 assert.equal(f.get().sendCount,0);
});
test('a replaced manifest or same-size original fails before a private Time Machine claim',async()=>{
 for(const change of ['changeManifest','changeOriginal']){
  const f=privateHistoryFixture(),p=await f.preview();
  f[change]();
  assert.equal((await f.publish(p.body.revision)).body.error,'editorial_changed');
  assert.equal(f.get().row,null);
  assert.equal(f.get().sendCount,0);
 }
});
test('private Time Machine resumes a definite rejection and blocks an ambiguous retry',async()=>{
 for(const mode of ['failSecond','timeoutSecond']){
  const f=privateHistoryFixture({mode,transform:m=>{m.description+=' '+m.description.repeat(5)}}),p=await f.preview();
  assert.equal(p.status,200);
  assert.equal(p.body.parts.length,2);
  assert.equal((await f.publish(p.body.revision)).status,mode==='failSecond'?502:503);
  assert.equal(f.get().row.next_part,1);
  const reopened=await f.preview();
  assert.equal(reopened.body.next_part,1);
  const retry=await f.publish(reopened.body.revision);
  assert.equal(retry.body.status??retry.body.error,mode==='failSecond'?'published':'delivery_unconfirmed');
  assert.deepEqual(f.get().sends,mode==='failSecond'?['sendPhoto','sendMessage','sendMessage']:['sendPhoto','sendMessage']);
  assert.deepEqual(f.get().uploaded,[f.original]);
 }
});
test('Time Machine sends all photos as a single album when appropriate',async()=>{
 const f=fixture({space:'history',item:{...history,photos:[...history.photos,{url:'https://brand.example/second.jpg',caption:'Второе фото',credit:'Музей'}]}});const p=await f.call('editorial_preview');assert.equal(p.body.photos.length,2);const r=await f.call('editorial_publish',{revision:p.body.revision});assert.equal(r.body.status,'published');assert.deepEqual(f.get().sends,['sendMediaGroup']);assert.equal(r.body.message_ids.length,2);
});
test('a confirmed failure resumes at the unsent text and never repeats the photograph',async()=>{
 const f=fixture({space:'history',item:{...history,description:'Полный текст. '.repeat(100)},mode:'failSecond'});const p=await f.call('editorial_preview');
 assert.equal((await f.call('editorial_publish',{revision:p.body.revision})).status,502);assert.equal(f.get().row.next_part,1);
 assert.equal((await f.call('editorial_publish',{revision:p.body.revision})).body.status,'published');assert.deepEqual(f.get().sends,['sendPhoto','sendMessage','sendMessage']);
});
test('an ambiguous partial delivery blocks retries',async()=>{
 const f=fixture({space:'history',item:{...history,description:'Полный текст. '.repeat(100)},mode:'timeoutSecond'});const p=await f.call('editorial_preview');assert.equal((await f.call('editorial_publish',{revision:p.body.revision})).body.error,'delivery_unconfirmed');const n=f.get().sendCount;assert.equal(f.get().row.status,'uncertain');assert.equal((await f.call('editorial_publish',{revision:p.body.revision})).body.error,'delivery_unconfirmed');assert.equal(f.get().sendCount,n);
});
test('failed acknowledgement storage retries only storage, not Telegram',async()=>{
 const f=fixture({mode:'checkpointFailure'});const p=await f.call('editorial_preview');await f.call('editorial_publish',{revision:p.body.revision});assert.equal(f.get().sendCount,1);assert.equal(f.get().checkpoints,3);assert.equal(f.get().row.status,'uncertain');
});

test('Finds previews and sends actual photos, copy and the matching Wildberries product after approval',async()=>{
 const item={id:'wb-123',title:'Сумка',category:'Сумки',description:'Мягкая сумка',stylist:'Добавь к жакету.',
  wb_article:'123',price:2000,url:'https://www.wildberries.ru/catalog/123/detail.aspx',
  photos:[{url:'https://basket-01.wbbasket.ru/photo/1.jpg'},{url:'https://basket-01.wbbasket.ru/photo/2.jpg'}]};
 assert.throws(()=>buildEditorial('finds',{...item,url:item.url.replace('123','456')}),/editorial_unavailable/);
 assert.throws(()=>buildEditorial('finds',{...item,photos:[{url:photo},item.photos[1]]}),/editorial_photo_required/);
 const f=fixture({space:'finds',item});const preview=await f.call('editorial_preview');
 assert.equal(preview.status,200);assert.equal(f.get().sendCount,0);
 for(const value of [item.title,item.description,item.stylist,item.url])assert(preview.body.html.includes(value));
 const sent=await f.call('editorial_publish',{revision:preview.body.revision});
 assert.equal(sent.body.status,'published');assert.deepEqual(f.get().sends,['sendMediaGroup']);
});

test('Finds accepts direct originals on Wildberries regional CDN for the matching product',()=>{
 const url='https://mow-basket-cdn-57.geobasket.ru/vol10271/part1027167/1027167295/images/big/1.webp?picsUpdate=0';
 assert.equal(findsPhoto(url,'1027167295'),url);
 assert.throws(()=>findsPhoto(url,'1027167296'),/editorial_photo_required/);
 assert.throws(()=>findsPhoto(url.replace('geobasket.ru','geobasket.ru.example.org'),'1027167295'),/editorial_photo_required/);
});
test('The optional Finds WebP converter prepares a JPEG while other publication paths stay strict',async()=>{
 const webp=new Uint8Array(132);webp.set(Buffer.from('RIFF'));webp.set(Buffer.from('WEBP'),8);
 const fetcher=async()=>new Response(webp);
 await assert.rejects(downloadPublicationPhotos(['https://example.org/1.webp'],fetcher),/media_format_invalid/);
 const jpg=new Uint8Array(132);jpg.set([255,216,255]);
 const [photo]=await downloadPublicationPhotos(['https://example.org/1.webp'],fetcher,async bytes=>{
  assert.deepEqual(bytes,webp);return jpg;
 });
 assert.equal(photo.mime,'image/jpeg');
 assert.deepEqual(photo.bytes,jpg);
});

test('Fashion and history use the same WebP normalization before moderation',async()=>{for(const [space,item] of [['fashion',news],['history',history]]){let calls=0;const f=fixture({space,item,mode:'webp',convertWebp:async bytes=>{calls++;assert.equal(String.fromCharCode(...bytes.slice(8,12)),'WEBP');const jpg=new Uint8Array(132);jpg.set([255,216,255]);return jpg}});const p=await f.call('editorial_preview');assert.equal(p.status,200);assert.equal(calls,1);assert.equal(f.get().sendCount,0)}});
test('Fashion uses only an attributed approved fallback and binds it to the preview',async()=>{const url='https://brand.example/fallback.jpg';const f=fixture({mode:'fallback',item:{...news,image_fallbacks:[{url,credit:'Official fallback',source_url:'https://brand.example/article',rights:'publisher_preview_hotlink'}]}});const p=await f.call('editorial_preview');assert.equal(p.status,200);assert.deepEqual(p.body.photos,[url]);assert(p.body.html.includes('Official fallback'));assert(!p.body.html.includes(news.image_credit));assert.equal(f.get().sendCount,0);const no=fixture({mode:'fallback',item:{...news,image_fallbacks:[{url,credit:'No rights',source_url:'https://brand.example/article'}]}});assert.equal((await no.call('editorial_preview')).body.error,'media_download_failed')});

const fashionAlbum=Array.from({length:10},(_,i)=>({url:'https://brand.example/'+i+'.jpg',alt:'Кадр '+i,credit:'Бренд',source_url:news.url,rights:'publisher_preview_hotlink'}));
test('Fashion Daily supports one to ten unique attributed photos; reserve photos are not album images',()=>{
 const p=buildEditorial('fashion',{...news,photos:fashionAlbum,image_fallbacks:[{url:'https://brand.example/reserve.jpg'}]});
 assert.equal(p.photos.length,10);assert.equal(p.parts.length,1);assert.equal(p.parts[0].photos.length,10);assert.equal((p.html.match(/Источник:/g)||[]).length,1);
 assert.equal(buildEditorial('fashion',{...news,photos:[fashionAlbum[0],fashionAlbum[0]]}).photos.length,1);
 assert.throws(()=>buildEditorial('fashion',{...news,photos:[...fashionAlbum,{...fashionAlbum[0],url:'https://brand.example/10.jpg'}]}),/too_many_images/);
 assert.throws(()=>buildEditorial('fashion',{...news,photos:[{...fashionAlbum[0],rights:null}]}),/editorial_photo_required/);
});
test('Fashion album previews and sends all ten distinct photos in one media group only after confirmation',async()=>{
 const f=fixture({item:{...news,photos:fashionAlbum},mode:'distinctAlbum'});
 const p=await f.call('editorial_preview');assert.equal(p.status,200);assert.equal(p.body.photos.length,10);assert.equal(f.get().sendCount,0);
 const sent=await f.call('editorial_publish',{revision:p.body.revision,text:p.body.text});assert.equal(sent.body.status,'published');assert.deepEqual(f.get().sends,['sendMediaGroup']);assert.equal(sent.body.message_ids.length,10);
});
test('Fashion removes byte-identical album images before revision and fails closed on broken albums',async()=>{
 const item={...news,photos:fashionAlbum};const f=fixture({item});
 const p=await f.call('editorial_preview');assert.equal(p.status,200);assert.equal(p.body.photos.length,1);assert.equal(f.get().sendCount,0);
 const broken=fixture({item:{...item,image_fallbacks:[{url:'https://brand.example/reserve.jpg',credit:'Бренд',source_url:news.url,rights:'publisher_preview_hotlink'}]},mode:'image403'});
 assert.equal((await broken.call('editorial_preview')).body.error,'media_download_failed');assert.equal(broken.get().sendCount,0);
});

test('The one-off ZARINA history publication preserves all eleven photos and the original description without repeated credits',()=>{
 const item={...history,id:'style-time-machine-20261204-zarina-gatsiev',source_url:history.photos[0].source_url,photos:Array.from({length:11},(_,i)=>({...history.photos[0],url:'https://brand.example/'+i+'.jpg',caption:'Кадр '+i}))};
 const p=buildEditorial('history',item);assert.equal(p.photos.length,11);assert.deepEqual(p.parts.map(x=>x.photos?.length),[10,1]);assert(p.plain.includes(item.description));assert(!p.plain.includes('Кадр '));assert.equal((p.plain.match(/Фото:/g)||[]).length,1);assert(!p.plain.includes('Тогда'));
});

test('private Fashion requires owner approval for the exact manifest and stored image before Telegram',async()=>{
 const id='fd-2026-12-06-'+'a'.repeat(64),root='fashion-daily/'+id+'/';
 const jpeg=Buffer.from([255,216,255,...Array(197).fill(5)]);
 const digest=raw=>createHash('sha256').update(raw).digest('hex');
 const key=digest(jpeg),object=root+key+'.jpg';
 const draft={schema_version:1,mode:'private_fashion_daily',id,publication_allowed:false,
  publication_status:'unpublished',item:{id,title:news.title,summary:news.summary,source:news.source,url:news.url,
   photos:[{url:photo,credit:'Photographer',source_url:news.url,rights:'unknown',object,sha256:key,bytes:jpeg.length}]}};
 let raw=Buffer.from(JSON.stringify(draft)),approval,bytes=jpeg,reads=[];
 const f=fixture({item:{id},privateFashion:cardId=>ownerPrivateFashion(cardId,approval,async path=>{
  reads.push(path);
  return new Response(path===object?bytes:raw);
 })});
 approval=JSON.stringify({[id]:'b'.repeat(64)});
 assert.equal((await f.call('editorial_preview')).body.error,'editorial_changed');
 assert.deepEqual(reads,[root+'manifest.json']);
 approval=JSON.stringify({[id]:digest(raw)});
 const preview=await f.call('editorial_preview');
 assert.equal(preview.status,200);
 assert(preview.body.plain.includes('Photographer'));
 assert.deepEqual(f.get().sends,[]);
 bytes=Buffer.from(jpeg);bytes[3]^=1;
 assert.notEqual((await f.call('editorial_publish',{revision:preview.body.revision})).status,200);
 assert.deepEqual(f.get().sends,[]);
 bytes=jpeg;
 assert.equal((await f.call('editorial_publish',{revision:preview.body.revision})).body.status,'published');
 assert.deepEqual(f.get().sends,['sendPhoto']);
 assert.equal((await f.call('editorial_publish',{revision:preview.body.revision})).body.error,'already_published');
 assert.deepEqual(f.get().sends,['sendPhoto']);
 delete draft.item.photos[0].object;delete draft.item.photos[0].sha256;delete draft.item.photos[0].bytes;
 raw=Buffer.from(JSON.stringify(draft));approval=JSON.stringify({[id]:digest(raw)});
 assert.equal((await f.call('editorial_preview')).body.error,'editorial_photo_required');
});

test('owner can confirm private Fashion text without waiting for photo approval',async()=>{
 const id='fd-2026-12-06-'+'a'.repeat(64),path='fashion-daily/'+id+'/manifest.json';
 const draft={schema_version:1,mode:'private_fashion_daily',id,publication_allowed:false,
  publication_status:'unpublished',item:{id,title:news.title,summary:news.summary,source:news.source,url:news.url,
   photos:[{url:photo}],article_sections:[{paragraphs:[news.why]}]}};
 const f=fixture({item:{id},privateFashion:cardId=>ownerPrivateFashion(cardId,undefined,async key=>{
  assert.equal(key,path);
  return new Response(JSON.stringify(draft));
 })});
 const preview=await f.call('editorial_preview');
 assert.equal(preview.status,200);
 assert.equal(preview.body.publication_mode,'text');
 assert.deepEqual(preview.body.photos,[]);
 assert(preview.body.html.includes(news.url));
 assert(preview.body.plain.includes(news.why));
 assert.deepEqual(f.get().sends,[]);
 draft.item.photos=[];
 assert.equal((await f.call('editorial_publish',{revision:preview.body.revision})).body.error,'editorial_changed');
 assert.deepEqual(f.get().sends,[]);
 const updated=await f.call('editorial_preview');
 assert.equal(updated.body.publication_mode,'text');
 assert.equal((await f.call('editorial_publish',{revision:updated.body.revision})).body.status,'published');
 assert.equal((await f.call('editorial_publish',{revision:updated.body.revision})).body.error,'already_published');
 assert.deepEqual(f.get().sends,['sendMessage']);
 assert.deepEqual(f.get().messages[0].link_preview_options,{is_disabled:true});
});

test('unknown publication keeps manual Fashion preview, exact approval and duplicate protection',async()=>{
 const id='fd-2026-12-06-'+'c'.repeat(64),root='fashion-daily/'+id+'/';
 const digest=raw=>createHash('sha256').update(raw).digest('hex');
 const jpeg=Buffer.from([255,216,255,...Array(197).fill(9)]);
 const key=digest(jpeg),object=root+key+'.jpg';
 const draft={schema_version:2,mode:'private_fashion_daily',id,publication_allowed:false,
  publication_status:'unpublished',item:{id,title:news.title,summary:news.summary,source:news.source,url:news.url,
   date:null,published_at:null,added_at:'2026-12-06',discovered_at:'2026-12-06T09:30:00+03:00',
   sources:[{url:news.url,date:null}],
   photos:[{url:photo,credit:'Photographer',source_url:news.url,object,sha256:key,bytes:jpeg.length}]}};
 let raw=Buffer.from(JSON.stringify(draft)),approval;
 const f=fixture({item:{id},privateFashion:cardId=>ownerPrivateFashion(cardId,approval,
  async path=>new Response(path===object?jpeg:raw))});
 const text=await f.call('editorial_preview');
 assert.equal(text.body.publication_mode,'text');
 assert(text.body.html.includes(news.url));
 assert.deepEqual(f.get().sends,[]);
 approval=JSON.stringify({[id]:digest(raw)});
 const preview=await f.call('editorial_preview');
 assert.equal(preview.status,200);
 assert(preview.body.plain.includes('Photographer'));
 assert.deepEqual(f.get().sends,[]);
 const saved=raw;
 draft.item.date='2026-12-06';raw=Buffer.from(JSON.stringify(draft));
 assert.equal((await f.call('editorial_preview')).body.error,'editorial_changed');
 approval=undefined;
 assert.equal((await f.call('editorial_preview')).body.error,'editorial_unavailable');
 raw=saved;approval=JSON.stringify({[id]:digest(raw)});
 assert.equal((await f.call('editorial_publish',{revision:preview.body.revision})).body.status,'published');
 assert.equal((await f.call('editorial_publish',{revision:preview.body.revision})).body.error,'already_published');
 assert.deepEqual(f.get().sends,['sendPhoto']);
});


test('Owner rejection of an exact editorial item does not download media or send anything',async()=>{
 for(const [space,item] of [['fashion',news],['history',history]]){
  const guest=fixture({space,item});
  assert.equal((await guest.call('editorial_reject',{confirm:true})).status,403);
  const f=fixture({space,item,includePrivate:true});
  assert.equal((await f.call('editorial_reject')).status,403);
  const r=await f.call('editorial_reject',{confirm:true});
  assert.equal(r.status,200);assert.equal(r.body.status,'rejected');
  assert.equal(f.get().photos,0);assert.equal(f.get().sendCount,0);
  assert.equal((await f.call('editorial_status')).body.status,'rejected');
  const preview=await f.call('editorial_preview');
  assert.equal(preview.body.status,'rejected');
  assert.equal((await f.call('editorial_publish',{revision:preview.body.revision})).body.error,'rejected');
  assert.equal(f.get().sendCount,0);
 }
});
