/* My Space notification center. No background polling; authenticated API only. */
class MySpaceNotifications {
 constructor({token,authorized=()=>true,showSpace,navigate,login,currentSpace}){
  Object.assign(this,{token,authorized,showSpace,navigate,login,currentSpace});this.generation=0;this.readRevision=0;this.items=[];this.filter='all';this.pending=[];this.lastCount=0;this.unread=0;this.loaded=false;this.more=false;this.publicKey='';this.serverTime=new Date().toISOString();this.returnTop=0;this.opening=false;
  try{const q=JSON.parse(localStorage.getItem('myspace.notice.read-queue.v1')||'[]');if(Array.isArray(q))this.pending=q.filter(x=>x&&((x.action==='read'&&/^[a-f0-9-]{36}$/.test(x.id))||(x.action==='read_all'&&Number.isFinite(Date.parse(x.before))))).slice(-200)}catch{}
  this.$=id=>document.getElementById(id);this.apiURL='https://rjnfokknhjmtuzturvub.supabase.co/functions/v1/myspace-notifications';
  try{this.device=localStorage.getItem('myspace.notice.device')||crypto.randomUUID();localStorage.setItem('myspace.notice.device',this.device)}catch{this.device=crypto.randomUUID()}
  this.$('openNotifications').onclick=()=>this.showSpace('notifications');this.$('noticesBack').onclick=()=>this.showSpace('hub');
  this.$('noticesSettings').onclick=()=>this.showSpace('notificationSettings');this.$('notificationSettingsBack').onclick=()=>this.showSpace('notifications');
  this.$('openNotificationSettings').onclick=()=>this.showSpace('notificationSettings');
  this.$('noticeTargetsBack').onclick=()=>this.showSpace('notifications');
  this.$('noticesReadAll').onclick=()=>this.readAll();this.$('noticesMore').onclick=()=>this.refresh(true).catch(()=>{});this.$('noticesNew').onclick=()=>this.refresh(false,true).catch(()=>{});
  document.querySelectorAll('[data-notice-filter]').forEach(b=>b.onclick=()=>{this.filter=b.dataset.noticeFilter;this.render();this.refresh().catch(()=>{})});
  this.$('noticeEnable').onclick=()=>this.enable();this.$('noticeDisable').onclick=()=>this.disable();this.$('noticeSave').onclick=()=>this.savePrefs();
  navigator.serviceWorker?.addEventListener('message',e=>{if(e.data?.type==='myspace-push')this.count(true)});
  window.addEventListener('online',()=>this.resume());
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)this.resume()});
 }
 async api(action,extra={},signal){
  const generation=this.generation;if(!this.authorized())throw Error('login_required');
  const token=await this.token();if(generation!==this.generation)throw Error('session_closed');
  if(!token){this.login();throw Error('login_required')}
  const {response,data}=await msRequestJSON(this.apiURL,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({action,...extra}),cache:'no-store',signal});
  if(generation!==this.generation)throw Error('session_closed');
  if(!response.ok){if(response.status===401)this.login();throw Error(data.error||'request_failed')}return data;
 }
 async ready(){await this.flush();if(!this.authorized())return;if(this.currentSpace()!=='notifications')await this.count();
  const params=new URLSearchParams(location.search),id=params.get('notice');if(id&&!this.handledLink){this.handledLink=true;try{const {item}=await this.api('get',{id});if(item){await this.open(item,params.get('deliveries')?.split(',')||[])}else{this.showSpace('notifications');this.message('Это уведомление больше недоступно.')}}catch{this.handledLink=false}}
 }
 async resume(){if(!this.authorized())return;try{await this.flush();if(this.currentSpace()==='notifications')await this.refresh();else await this.count()}catch{}}
 message(text){this.$('noticesMessage').textContent=text}
 async count(force=false){if(!this.authorized())return false;if(this.counting)return this.counting;if(!force&&Date.now()-this.lastCount<30000)return true;
  const revision=this.readRevision;
  this.counting=(async()=>{try{const d=await this.api('count');if(revision!==this.readRevision||this.pending.length)return true;if(!Number.isInteger(d.unread)||d.unread<0)return false;this.unread=d.unread;this.lastCount=Date.now();this.badge();return true}catch{return false}finally{this.counting=null}})();return this.counting;
 }
 badge(){const b=this.$('noticeBadge');b.hidden=this.unread===0;b.textContent=this.unread>9?'9+':String(this.unread);this.$('openNotifications').setAttribute('aria-label','Уведомления, непрочитанных: '+this.unread);
  const badge=this.unread?navigator.setAppBadge?.(this.unread):navigator.clearAppBadge?.();
  badge?.catch(()=>{});
 }
 async refresh(more=false,apply=false){
  const filter=this.filter,generation=this.generation;
  if(this.loading){
   if(this.loadingFilter===filter)return this.loading;
   await this.loading.catch(()=>{});
   if(filter!==this.filter||generation!==this.generation)return false;
   return this.refresh(false,apply);
  }
  this.loadingFilter=filter;
  this.loading=(async()=>{try{
   await this.flush();if(filter!==this.filter||generation!==this.generation)return false;
   this.message(this.loaded?'':'Загружаю уведомления…');const last=this.items.at(-1);const data=await this.api('list',{unread:filter==='unread',cursor:more&&last?{at:last.created_at,id:last.id}:null});
   if(filter!==this.filter||generation!==this.generation)return false;
   if(!Array.isArray(data.items))throw Error('invalid_notifications');
   this.serverTime=data.server_time;this.prefs=data.prefs;this.footer();
   const incoming=data.items;
   if(!more&&!apply&&this.loaded&&this.loadedFilter===filter&&this.$('notificationsSpace').scrollTop>80&&incoming.some(x=>!this.items.some(y=>y.id===x.id))){this.$('noticesNew').hidden=false;this.message('');await this.count(true);return}
   this.items=more?[...this.items,...incoming.filter(x=>!this.items.some(y=>y.id===x.id))]:incoming;this.more=data.more;this.loaded=true;this.loadedFilter=filter;this.$('noticesNew').hidden=true;this.render();this.message('');await this.count(true);
  }catch(e){if(generation!==this.generation||filter!==this.filter)return false;this.message(e.message==='login_required'?'Войди, чтобы открыть уведомления.':this.items.length?'Не удалось обновить. Показаны ранее загруженные уведомления.':'Не удалось загрузить уведомления. Потяни вниз, чтобы повторить.');throw e}
  finally{this.loading=null}})();return this.loading;
 }
 render(){const root=this.$('noticesList'),top=this.$('notificationsSpace').scrollTop;root.replaceChildren();let previous='';
  document.querySelectorAll('[data-notice-filter]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.noticeFilter===this.filter)));
  const visible=this.items.filter(x=>this.filter!=='unread'||!x.read_at);
  if(!visible.length){const e=document.createElement('p');e.className='ms-notice-message';e.textContent=this.filter==='unread'?'Всё прочитано':'Уведомлений пока нет';root.append(e)}
  for(const item of visible){const day=this.day(item.created_at);if(day!==previous){const h=document.createElement('div');h.className='ms-notice-day';h.textContent=day;root.append(h);previous=day}
   const button=document.createElement('button');button.type='button';button.className='ms-notice-row'+(item.read_at?' read':'');
   const dot=document.createElement('span');dot.className='ms-notice-dot';dot.setAttribute('aria-hidden','true');
   const copy=document.createElement('span');copy.className='ms-notice-copy';const meta=document.createElement('span');meta.className='ms-notice-meta';
   const category=document.createElement('span');category.textContent={draft:'MODA',edit:'MODA',updates:'MY SPACE',error:'ВАЖНО',published:'MODA',oura:'OURA RING'}[item.category]||'MY SPACE';const time=document.createElement('span');time.textContent=new Date(item.created_at).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit',timeZone:'Europe/Moscow'});meta.append(category,time);
   const archived=Array.isArray(item.targets)&&item.targets.length>0&&this.activeTargets(item).length===0;
   const title=document.createElement('strong');title.textContent=archived?'Архивное уведомление':item.title;const body=document.createElement('p');body.textContent=archived?'Этот раздел больше недоступен.':item.body;copy.append(meta,title,body);
   const arrow=document.createElement('span');arrow.className='ms-notice-arrow';arrow.textContent='›';arrow.setAttribute('aria-hidden','true');button.append(dot,copy,arrow);button.onclick=()=>this.open(item);root.append(button);
  }
  this.$('noticesMore').hidden=!this.more;this.$('noticesReadAll').disabled=this.unread===0;this.$('notificationsSpace').scrollTop=top;
 }
 day(at){const format=d=>new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit'}).format(d);const d=new Date(at),now=new Date();return format(d)===format(now)?'Сегодня':format(d)===format(new Date(now-86400000))?'Вчера':d.toLocaleDateString('ru-RU',{day:'numeric',month:'long',year:'numeric',timeZone:'Europe/Moscow'})}
 activeTargets(item){return (Array.isArray(item.targets)?item.targets:[]).filter(t=>t&&!['reels','trends'].includes(t.space)&&!(t.space==='notifications'&&['reels','trends'].includes(t.id)))}
 async open(item,delivery_ids=[]){if(this.opening)return;this.opening=true;this.returnTop=this.$('notificationsSpace').scrollTop;
  try{if(!item.read_at){item.read_at=new Date().toISOString();this.unread=Math.max(0,this.unread-1);this.readRevision++;this.badge()}
   this.pending.push({action:'read',id:item.id,delivery_ids});this.flush();
   const targets=this.activeTargets(item);
   if(!targets.length){this.showSpace('hub');return}
   if(targets.length===1)await this.navigate(targets[0]);else{this.showSpace('noticeTargets');const root=this.$('noticeTargetsList');root.replaceChildren();for(const t of targets){const b=document.createElement('button');b.type='button';b.className='ms-notice-action ms-notice-target';const label={moda:'Moda',fashion:'Fashion Daily',history:'Style Time Machine',oura:'Oura Ring'}[t.space]||'Материал';b.textContent=label+' · '+t.id;b.onclick=()=>this.navigate(t);root.append(b)}}
  }catch{this.showSpace('notifications');this.message('Материал временно недоступен. Попробуй открыть его ещё раз.')}finally{this.opening=false}
 }
 async readAll(){this.readRevision++;const before=this.serverTime;this.items.forEach(x=>{if(x.created_at<=before)x.read_at=new Date().toISOString()});this.unread=0;this.badge();this.render();this.pending.push({action:'read_all',before});await this.flush();await this.count(true)}
 persistReads(){try{localStorage.setItem('myspace.notice.read-queue.v1',JSON.stringify(this.pending.slice(-200)))}catch{}}
 async flush(){
  this.persistReads();if(!this.authorized()||!this.pending.length)return;
  if(this.flushing)return this.flushing;
  this.flushing=msDeadline(async signal=>{
   while(this.pending.length&&!signal.aborted){
    const x=this.pending[0];try{await this.api(x.action,x,signal);if(this.pending[0]!==x)break;this.pending.shift();this.persistReads()}catch{break}
   }
  }).catch(()=>{}).finally(()=>this.flushing=null);
  return this.flushing;
 }
 enter(){if(this.loaded){this.render();requestAnimationFrame(()=>this.$('notificationsSpace').scrollTop=this.returnTop)}this.refresh().catch(()=>{})}
 footer(){const time=m=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');if(this.prefs)this.$('noticesFooter').textContent=this.prefs.quiet_start===this.prefs.quiet_end?'Тихие часы отключены':'☾ Тихие часы '+time(this.prefs.quiet_start)+'–'+time(this.prefs.quiet_end)+' · Москва'}
 settings(){
  if(!this.settingsLoading)this.settingsLoading=this.loadSettings().finally(()=>this.settingsLoading=null);
  return this.settingsLoading;
 }
 async loadSettings(){try{const d=await this.api('preferences',{device_id:this.device});this.deviceEnabled=d.device_enabled;this.prefs=d.prefs;this.publicKey=d.public_key;const root=this.$('noticeCategoryPrefs');root.replaceChildren();
  for(const [kind,label] of Object.entries({draft:'Готовые черновики',edit:'Выполненные правки',updates:'Общий дайджест обновлений',error:'Важные ошибки',published:'Успешные публикации',oura:'Кольцо Oura'})){
   const row=document.createElement('div');row.className='ms-notice-category';const text=document.createElement('span');text.textContent=label;row.append(text);
   for(const channel of ['center','push']){const l=document.createElement('label'),input=document.createElement('input');input.type='checkbox';input.dataset.kind=kind;input.dataset.channel=channel;input.checked=this.prefs[channel+'_categories'].includes(kind);input.setAttribute('aria-label',label+': '+(channel==='push'?'push':'в центре'));l.append(input,document.createTextNode(channel==='push'?' Push':' Центр'));row.append(l)}root.append(row)}
  const time=m=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');this.$('noticeQuietStart').value=time(this.prefs.quiet_start);this.$('noticeQuietEnd').value=time(this.prefs.quiet_end);this.$('noticeSettingsMessage').textContent='';this.footer();await this.permissionStatus();
 return true;}catch{this.$('noticeSettingsMessage').textContent='Не удалось загрузить настройки. Вернись и попробуй ещё раз.';return false}}
 async permissionStatus(){let text;const supported='Notification' in window&&'PushManager' in window&&'serviceWorker' in navigator;const ios=/iPad|iPhone|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);const standalone=window.matchMedia('(display-mode: standalone)').matches||navigator.standalone;
  if(ios&&!standalone)text='Добавь My Space на экран «Домой» и открой с его иконки.';else if(!supported)text='Push недоступны в этом окружении. Центр уведомлений работает.';else if(Notification.permission==='denied')text='Push запрещены в iOS. Измени разрешение в настройках уведомлений My Space.';else if(Notification.permission==='granted'){try{const reg=await msDeadline(()=>navigator.serviceWorker.ready,5000),sub=await msDeadline(()=>reg.pushManager.getSubscription(),5000);text=sub&&this.deviceEnabled!==false?'Включены на этом устройстве':'Отключены на этом устройстве'}catch{text='Не удалось проверить подключение'}}else text='Push пока не включены.';
  this.$('noticePermission').textContent=text;this.$('noticeEnable').disabled=!supported||(ios&&!standalone)||(supported&&Notification.permission==='denied')||!this.publicKey;
 }
 async enable(){// Permission must be requested directly from the user gesture.
  const permission=Notification.requestPermission();this.$('noticeEnable').disabled=true;
  try{if(await msDeadline(()=>permission,60000)!=='granted'){await this.permissionStatus();return}const reg=await msDeadline(()=>navigator.serviceWorker.ready,5000);let sub=await msDeadline(()=>reg.pushManager.getSubscription(),5000);if(!sub){const raw=atob(this.publicKey.replace(/-/g,'+').replace(/_/g,'/').padEnd(Math.ceil(this.publicKey.length/4)*4,'='));sub=await msDeadline(()=>reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:Uint8Array.from(raw,c=>c.charCodeAt(0))}),10000)}await this.api('subscribe',{device_id:this.device,subscription:sub.toJSON()});this.deviceEnabled=true;await this.permissionStatus();this.$('noticeSettingsMessage').textContent='Уведомления подключены.'}catch{this.$('noticeSettingsMessage').textContent='Не удалось подключить push. Попробуй ещё раз.'}finally{await this.permissionStatus()}
 }
 async disable(){try{await this.api('unsubscribe',{device_id:this.device});this.deviceEnabled=false;const reg=await msDeadline(()=>navigator.serviceWorker.ready,5000),sub=await msDeadline(()=>reg.pushManager.getSubscription(),5000);if(sub)await msDeadline(()=>sub.unsubscribe(),5000);await this.permissionStatus();this.$('noticeSettingsMessage').textContent='Push отключены на этом устройстве.'}catch{this.$('noticeSettingsMessage').textContent='Не удалось отключить. Проверь соединение и повтори.'}}
 async savePrefs(){const categories=channel=>[...this.$('noticeCategoryPrefs').querySelectorAll('input:checked')].filter(x=>x.dataset.channel===channel).map(x=>x.dataset.kind);const minutes=id=>{const [h,m]=this.$(id).value.split(':').map(Number);return h*60+m};try{const d=await this.api('preferences',{values:{push_categories:categories('push'),center_categories:categories('center'),quiet_start:minutes('noticeQuietStart'),quiet_end:minutes('noticeQuietEnd')}});this.prefs=d.prefs;this.loaded=false;this.items=[];this.footer();await this.count(true);this.$('noticeSettingsMessage').textContent='Настройки сохранены.'}catch{this.$('noticeSettingsMessage').textContent='Не удалось сохранить. Проверь соединение и повтори.'}}
 async logout(){
  try{await this.api('unsubscribe',{device_id:this.device})}catch(error){
   // A local logout is safe if this browser has no live push subscription.
   if(!navigator.serviceWorker?.getRegistration||!('PushManager' in window))return;
   const reg=await msDeadline(()=>navigator.serviceWorker.getRegistration(),5000);
   const sub=reg&&await msDeadline(()=>reg.pushManager.getSubscription(),5000);
   if(sub&&!await msDeadline(()=>sub.unsubscribe(),5000))throw error;
  }
 }
 reset(){
  this.generation++;this.items=[];this.loaded=false;this.pending=[];this.persistReads();this.unread=0;this.lastCount=0;this.returnTop=0;this.more=false;this.prefs=null;this.publicKey='';
  this.badge();this.$('noticesList').replaceChildren();this.$('noticeTargetsList').replaceChildren();this.$('noticeCategoryPrefs').replaceChildren();
 }
}
window.MySpaceNotifications=MySpaceNotifications;
