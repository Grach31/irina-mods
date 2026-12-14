import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const html=readFileSync(new URL('../miniapp/index.html',import.meta.url),'utf8');
const readSource=html.slice(html.indexOf("let fashionDigest=null"),html.indexOf("const fashionSafeUrl="))
 .replace("import('./private-fashion.mjs?v=20261214-publication')","Promise.resolve(fixtureModule)");
const loadSource=html.slice(html.indexOf('async function loadFashion(force=false)'),html.indexOf('\nconst strip='));
const renderSource=html.slice(html.indexOf('function fashionOrder('),html.indexOf('function fashionOpen('));
const showSource=html.slice(html.indexOf('function showAllFashion()'),html.indexOf("$('fashionNewsRefresh').onclick"));
function fixture(){
 let owner=true,fail=false,failRender=false,skipPrivate=false,report={listed:2,loaded:1,unreadable:0,invalid:1},closed=false;
 const news={id:'private',url:'https://example.test/a',added_at:'2026-12-07',date:'2026-12-01',photos:[]};
 const older={id:'public',url:'https://example.test/b',added_at:'2026-12-04',date:'2026-12-04'};
 const recovered={id:'private2',url:'https://example.test/c',added_at:'2026-12-06',date:'2026-12-02',photos:[]};
 const elements=new Map();
 function element(){return {textContent:'',hidden:false,disabled:false,scrollTop:0,children:[],
  classList:{contains:()=>true,add(){},remove(){},toggle(){}},
  replaceChildren(){this.children=[]},appendChild(item){this.children.push(item)}}}
 const $=id=>{if(!elements.has(id))elements.set(id,element());return elements.get(id)};
 const reader={load:async()=>{if(fail)throw Error('private details must stay private');return report.loaded===2?[news,recovered]:[news]},report:()=>({...report}),owns:item=>owner&&[news,recovered].includes(item),close:()=>{closed=true}};
 const context=vm.createContext({
  $,document:{createElement:()=>element()},mayReadPrivate:()=>owner,authClient:async()=>({}),msDeadline:fn=>fn(),
  fixtureModule:{createPrivateFashionReader:()=>reader},
  currentSpace:'fashion',fashionOpen:()=>{},editorialPublisher:null,
  fashionDate:x=>x||'—',fashionSafeUrl:x=>x,
  fashionCard:item=>{if(failRender)throw Error('render failure');if(skipPrivate&&item===recovered)return null;return {id:item.id}},
  sameData:(a,b)=>JSON.stringify(a)===JSON.stringify(b),
  readJson:async()=>({edition_date:'2026-12-04',items:[older]}),
 });
 vm.runInContext(readSource+'\n'+loadSource+'\n'+renderSource+'\n'+showSource,context);
 return {context,$,news,older,recovered,report,fail:()=>fail=true,renderFail:value=>failRender=value,skipPrivate:value=>skipPrivate=value,
  signout:()=>{owner=false;context.resetPrivateFashion()},closed:()=>closed,
  items:()=>JSON.parse(vm.runInContext('JSON.stringify(fashionDigest.items)',context)),
  visible:()=>$('fashionList').children.map(x=>x.id)};
}
test('partial private read is visible and not reported as a successful refresh',async()=>{
 const f=fixture();
 assert.equal(await f.context.loadFashion(true),false);
 assert.deepEqual(f.visible(),['private','public']);
 assert.match(f.$('fashionPrivateStatus').textContent,/прочитано 1 из 2.*отклонено проверкой: 1.*в списке: 1/);
 f.report.loaded=2;f.report.invalid=0;
 assert.equal(await f.context.loadFashion(true),true);
 assert.match(f.$('fashionPrivateStatus').textContent,/прочитано 2 из 2.*в списке: 2/);
 assert.equal(f.$('fashionNewsRefresh').disabled,false);
 f.fail();
 assert.equal(await f.context.loadFashion(true),false);
 assert.equal(f.items().length,3);
 assert.match(f.$('fashionPrivateStatus').textContent,/не обновились/);
 assert.doesNotMatch(f.$('fashionPrivateStatus').textContent,/private details/);
 f.signout();
 assert(f.closed());
 assert.equal(f.$('fashionPrivateStatus').hidden,true);
 assert.deepEqual(f.visible(),['public']);
});
test('newly delivered news precedes older additions while publication dates stay unchanged',async()=>{
 const f=fixture();
 f.report.loaded=2;f.report.invalid=0;
 assert.equal(await f.context.loadFashion(true),true);
 assert.deepEqual(f.visible(),['private','private2','public']);
 assert.equal(f.news.date,'2026-12-01');
 assert.match(f.$('fashionPrivateStatus').textContent,/в списке: 2/);
 f.context.showAllFashion();
 assert.deepEqual(f.visible(),['private','private2','public']);
});
test('undated cards keep addition order, survive refresh and disappear on signout',async()=>{
 const f=fixture();
 f.report.loaded=2;f.report.invalid=0;
 Object.assign(f.news,{date:null,published_at:null});
 assert.equal(await f.context.loadFashion(true),true);
 assert.deepEqual(f.visible(),['private','private2','public']);
 f.recovered.added_at=f.news.added_at;
 f.context.showAllFashion();
 assert.deepEqual(f.visible(),['private2','private','public']);
 assert.equal(f.news.date,null);
 f.signout();
 assert.deepEqual(f.visible(),['public']);
});
test('unfiltered render mismatch is incomplete and is retried with unchanged data',async()=>{
 const f=fixture();f.report.loaded=2;f.report.invalid=0;
 f.skipPrivate(true);
 assert.equal(await f.context.loadFashion(true),false);
 assert.deepEqual(f.visible(),['private','public']);
 assert.match(f.$('fashionPrivateStatus').textContent,/прочитано 2 из 2.*в списке: 1.*Не удалось полностью отобразить ленту/);
 f.skipPrivate(false);
 assert.equal(await f.context.loadFashion(),true);
 assert.deepEqual(f.visible(),['private','private2','public']);
 assert.match(f.$('fashionPrivateStatus').textContent,/прочитано 2 из 2.*в списке: 2/);
 assert.doesNotMatch(f.$('fashionPrivateStatus').textContent,/Не удалось полностью отобразить/);
 f.context.showAllFashion();
 assert.equal(await f.context.loadFashion(true),true);
 assert.doesNotMatch(f.$('fashionPrivateStatus').textContent,/Не удалось полностью отобразить/);
});
test('a failed render is reported and retried even when the data has not changed',async()=>{
 const f=fixture();f.report.loaded=2;f.report.invalid=0;
 f.renderFail(true);
 assert.equal(await f.context.loadFashion(true),false);
 assert.match(f.$('fashionPrivateStatus').textContent,/Не удалось полностью отобразить ленту/);
 assert.doesNotThrow(()=>f.context.showAllFashion(),'a render error must not block opening or retrying');
 f.renderFail(false);
 f.context.showAllFashion();
 assert.equal(await f.context.loadFashion(true),true);
 assert.deepEqual(f.visible(),['private','private2','public']);
 assert.doesNotMatch(f.$('fashionPrivateStatus').textContent,/Не удалось полностью отобразить/);
});
test('returning to the visible Fashion Daily reloads news, not just images',()=>{
 const source=html.slice(html.indexOf('function refreshVisibleSpace()'),html.indexOf("window.addEventListener('pageshow'"));
 let loads=0,photos=0;
 const ctx=vm.createContext({document:{hidden:false},pwaSession:'fixture',currentSpace:'fashion',
  loadFashion:force=>{assert.equal(force,true);loads++},fashionRecoverImages:()=>photos++});
 vm.runInContext(source,ctx);
 ctx.refreshVisibleSpace();
 assert.equal(loads,1);assert.equal(photos,1);
 ctx.document.hidden=true;ctx.refreshVisibleSpace();
 ctx.document.hidden=false;ctx.pwaSession='';ctx.refreshVisibleSpace();
 assert.equal(loads,1);
});
