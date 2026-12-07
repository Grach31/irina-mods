/* Sensitive responses are never cached. Push always produces a visible notification. */
self.addEventListener('install',event=>self.skipWaiting());
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));

// Keep the PWA launch recoverable when Pages is unreachable. The worker already
// lives on the device, so the retry screen needs no network or stored app data.
self.addEventListener('fetch',event=>{
 const request=event.request;
 if(request.mode!=='navigate'||request.method!=='GET')return;
 const url=new URL(request.url),root=new URL(self.registration.scope);
 if(url.origin!==root.origin||![root.pathname,root.pathname+'index.html'].includes(url.pathname))return;
 event.respondWith(loadStartPage(request));
});

async function loadStartPage(request){
 const controller=new AbortController();
 const timer=setTimeout(()=>controller.abort(),12000);
 try{
  const response=await fetch(request,{signal:controller.signal});
  if(![502,503,504].includes(response.status))return response;
 }catch{
  // A network error or timeout reaches the same retry screen as a gateway outage.
 }finally{clearTimeout(timer)}
 return new Response(`<!doctype html><html lang="ru"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>My Space</title><style>
:root{color-scheme:light dark}body{font:1rem/1.5 system-ui;margin:0;padding:24px;min-height:80vh;display:grid;place-items:center}
main{max-width:28rem}h1{font-family:Georgia,serif}button{font:inherit;padding:.65rem 1.2rem}
</style><main><h1>My Space</h1><p>Не удалось загрузить My Space. Проверьте соединение и попробуйте ещё раз.</p>
<button type="button" onclick="location.reload()">Повторить</button></main></html>`,{
  status:503,headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}
 });
}

self.addEventListener('push',event=>event.waitUntil((async()=>{
 let data={};try{data=event.data?.json()||{}}catch{}
 const root=new URL('./',self.location.href);
 let target=new URL('?space=notifications',root);
 try{const candidate=new URL(data.url||'?space=notifications',root);if(candidate.origin===root.origin&&candidate.pathname===root.pathname)target=candidate}catch{}
 if(Array.isArray(data.delivery_ids))target.searchParams.set('deliveries',data.delivery_ids.slice(0,50).join(','));
 await self.registration.showNotification(String(data.title||'My Space'),{body:String(data.body||'Есть новые уведомления.'),icon:new URL('icon-192.png',root).href,badge:new URL('icon-192.png',root).href,tag:String(data.tag||'myspace'),data:{url:target.href},renotify:false});
 if('setAppBadge' in navigator&&Number.isInteger(data.unread))await navigator.setAppBadge(data.unread).catch(()=>{});
 const pages=await self.clients.matchAll({type:'window',includeUncontrolled:true});pages.forEach(c=>c.postMessage({type:'myspace-push'}));
})()));
self.addEventListener('notificationclick',event=>{event.notification.close();event.waitUntil((async()=>{
 const root=new URL('./',self.location.href);let url=new URL('?space=notifications',root);
 try{const candidate=new URL(event.notification.data?.url);if(candidate.origin===root.origin&&candidate.pathname===root.pathname)url=candidate}catch{}
 const pages=await self.clients.matchAll({type:'window',includeUncontrolled:true});const existing=pages.find(x=>x.url.startsWith(root.href));
 if(existing){
  const navigated=await existing.navigate(url.href).catch(()=>null);
  if(navigated){await navigated.focus();return}
 }
 await self.clients.openWindow(url.href);
})())});
