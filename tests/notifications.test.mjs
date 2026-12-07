import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validSubscription,safeTarget,groupJobs,notificationPayload,CATEGORIES} from '../supabase/functions/myspace-notifications/core.ts';
test('push endpoints reject SSRF, credentials, ports and invalid keys',()=>{
 const subscription={endpoint:'https://web.push.apple.com/QH/test',keys:{p256dh:'A'.repeat(87),auth:'B'.repeat(22)}};
 assert.equal(validSubscription(subscription),true);
 for(const endpoint of ['http://web.push.apple.com/x','https://evil.test/x','https://web.push.apple.com.evil.test/x','https://127.0.0.1/x','https://web.push.apple.com:8443/x','https://a:b@web.push.apple.com/x'])assert.equal(validSubscription({...subscription,endpoint}),false,endpoint);
 assert.equal(validSubscription({...subscription,keys:{auth:'bad'}}),false);
});
test('deep links allow only existing content sections',()=>{
 assert.equal(safeTarget({space:'moda',id:'draft-id'}),true);
 assert.equal(safeTarget({space:'https://evil.test',id:'x'}),false);
 assert.equal(safeTarget({space:'oura',id:'2026-11-14'}),true);
 assert.equal(safeTarget({space:'oura',id:'https://evil.test'}),false);
});
test('Oura has its own selectable notification category',()=>{assert.equal(CATEGORIES.includes('oura'),true);assert.equal(new Set(CATEGORIES).size,6)});
test('one push bundles all eligible notifications for each device',()=>{
 const job=(id,s)=>({id,subscription_id:s,notification:{id,title:'Правки готовы',body:'Подборка обновлена.'}});
 const groups=groupJobs([job('1','a'),job('2','a'),job('3','b')]);assert.deepEqual(groups.map(x=>x.length),[2,1]);
 const p=notificationPayload(groups[0],3);assert.equal(p.title,'Новое в My Space');assert.deepEqual(p.delivery_ids,['1','2']);assert.equal(p.unread,3);
 const one=notificationPayload(groups[1],1);assert.equal(one.notification_id,'3');assert.equal(one.tag,'3');
 assert.equal(one.url,'?space=notifications&notice=3');
});

// Legacy events stay in the archive and can be acknowledged; no retired
// screen can be selected, including within a digest that also has live targets.
test('notification navigation ignores retired Reels and Trend targets',async()=>{
 const {readFileSync}=await import('node:fs');
 const {runInNewContext}=await import('node:vm');
 const window={};
 runInNewContext(readFileSync(new URL('../miniapp/notifications.js',import.meta.url),'utf8'),{window});
 const notices=Object.create(window.MySpaceNotifications.prototype);
 const visited=[];
 Object.assign(notices,{
  opening:false,pending:[],unread:2,readRevision:0,
  $:()=>({scrollTop:0}),badge:()=>{},flush:()=>{},
  navigate:async target=>visited.push(target.space),showSpace:space=>visited.push(space)
 });
 const reels={space:'reels',id:'legacy-r'},trends={space:'trends',id:'legacy-t'},
       error={space:'notifications',id:'reels'},moda={space:'moda',id:'active'};
 const archived={id:'old',targets:[reels,trends,error]};
 assert.equal(notices.activeTargets(archived).length,0);
 await notices.open(archived);
 assert.deepEqual(visited,['hub']);
 const mixed={id:'mixed',targets:[reels,moda,trends]};
 assert.deepEqual(Array.from(notices.activeTargets(mixed),t=>t.space),['moda']);
 await notices.open(mixed);
 assert.deepEqual(visited,['hub','moda']);
 assert.equal(notices.pending.length,2);
 assert.equal(notices.unread,0);
});
