// Two independent browser contexts. PostgreSQL arbitration is tested in select-races.py.
const {chromium,webkit}=require('playwright');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const assert=require('node:assert/strict');
const path=require('node:path');
const read=file=>readFileSync(path.join(__dirname,'../miniapp',file),'utf8');
const hash=value=>createHash('sha256').update(value).digest('hex');
const now=Math.floor(Date.now()/1000), id='a'.repeat(32), url='https://shop.example/item';
const scope=hash('["select-profile","myspace"]');
const profile={scope,accountScope:scope,offline:false,channel:'select_v2',canPublish:true,until:now+3600};
const body=JSON.stringify({version:'select_card_v3',recipient:scope,request_id:id,index:0,url,
  title:'Сумка',body:'Я бы добавила шарф.',publication_allowed:false,expires:profile.until,
  observed:now,photos:[],media_reason:'missing',source_sha256:hash('source'),request_sha256:hash('request'),
  facts:{url,kind:'product',name:'Сумка',currency:'USD',price:'240'}});
const fingerprint=hash(body);
const html='<!doctype html>'+read('index.html').match(/<style>[\s\S]*?<\/style>/)[0]+
  '<style>'+read('myspace-editorial.css')+read('fashion-select.css')+'</style>'+
  '<section id="selectSpace"><div id="selectRoot"></div></section>';

async function open(browser,width,operation){
  const page=await browser.newPage({viewport:{width,height:820},serviceWorkers:'block'});
  page.setDefaultTimeout(8000);
  await page.route('**/*',route=>{
    const file=new URL(route.request().url()).pathname;
    if(file==='/')return route.fulfill({contentType:'text/html; charset=utf-8',body:html});
    if(file==='/private-moda-publish.mjs')return route.fulfill({contentType:'text/javascript',body:read(file.slice(1))});
    return route.abort();
  });
  await page.goto('https://isolated.invalid/');
  await page.addScriptTag({content:read('fashion-select.js')});
  await page.exposeFunction('operation',operation);
  await page.evaluate(async ({profile,id,url,body,fingerprint})=>{
    const {createEditorialCopyFields}=await import('/private-moda-publish.mjs');
    window.FashionSelect.mount(document.querySelector('#selectRoot'),profile,{
      history:async()=>({...profile,groups:[{request_id:id,rows:[{index:0,url,status:'editorial_confirmed',fingerprint}]}]}),
      card:async()=>({...profile,body,copy:{revision:0}}),copyFields:createEditorialCopyFields,
      edit:cmd=>operation({...cmd,action:'edit'}),moderation:operation,publication:async cmd=>{
        const reply=await operation(cmd);
        if(reply?.error)throw Error(reply.error);
        return reply;
      },
    });
  },{profile,id,url,body,fingerprint});
  await page.locator('.fs-edit:enabled').waitFor();
  assert.deepEqual(await page.locator('.fs-controls > button:visible').allTextContents(),
    ['Редактировать','Отклонить','Опубликовать в Telegram']);
  assert(await page.locator('.fs-controls').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  return page;
}

async function check(browser,mode){
  let status='draft', conflicts=0;
  function operation(cmd){
    assert.equal(cmd.id,id);
    assert.equal(cmd.fingerprint,fingerprint);
    if(cmd.action==='select_status')return {status};
    if(cmd.action==='select_preview')return {status,channel:'@stamboi',format:'HTML',
      text:'<b>Сумка</b>\n\nЯ бы добавила шарф.\n\n• <a href="'+url+'">Сумка</a> — shop.example — 240 USD\n\n<b>Итого: 240 USD</b>',digest:hash('test')};
    if(cmd.action==='select_reject'&&cmd.confirm===true)return {status:status='rejected'};
    assert.equal(cmd.action,mode);
    assert.equal(cmd.revision,0);
    assert.equal(status,'rejected');
    conflicts++;
    throw Error('select_unconfirmed');
  }
  const a=await open(browser,375,operation), b=await open(browser,1024,operation);
  try{
    if(mode==='edit'){
      await a.locator('.fs-edit').click();
      await a.locator('.mp-edit input').fill('Новая сумка');
      await a.locator('.mp-edit textarea').fill('Устаревшая правка');
    }else{
      await a.locator('.fs-publish').click();
      await a.locator('.fs-confirm').waitFor();
      const preview=a.locator('.fs-publication-text');
      assert.equal(await preview.locator('a').getAttribute('href'),url);
      const price=preview.locator('.fs-price');
      assert.equal(await price.textContent(),'240 USD');
      assert.equal(await price.evaluate(p=>p.getClientRects().length),1);
      assert.equal(await preview.locator('strong').last().textContent(),'Итого: 240 USD');
    }
    b.once('dialog',dialog=>dialog.accept());
    await b.locator('.fs-reject').click();
    const rejected=page=>page.locator('.fs-controls .fs-note').filter({hasText:/^Отклонено$/}).waitFor();
    await rejected(b);
    await a.locator(mode==='edit'?'.fs-save':'.fs-confirm').click();
    await rejected(a);
    assert.equal(conflicts,1);
    for(const page of [a,b]){
      assert.equal(await page.locator('.fs-controls button:visible, [data-editing]').count(),0);
      assert.equal(await page.locator('.fs-headline').textContent(),'Сумка');
      assert.doesNotMatch(await page.locator('.fs-controls').textContent(),/Сохранено/);
    }
    console.log(browser.browserType().name(),mode,'PASS rejected, editor and confirmation closed');
  }finally{await a.close();await b.close();}
}

async function partialPublication(browser,uncertain){
  let attempts=0, status='draft', retry_at=new Date(Date.now()+60000).toISOString();
  const page=await open(browser,375,cmd=>{
    if(cmd.action==='select_status')return {status,retry_at,next_part:1};
    if(cmd.action==='select_preview')return {status,retry_at,next_part:1,channel:'@stamboi',
      text:'Только текст',digest:hash('stable')};
    assert.equal(cmd.action,'select_publish');
    assert.equal(cmd.digest,hash('stable'));
    assert.equal(cmd.confirm,true);
    if(++attempts===1){
      if(uncertain){status='uncertain';return {error:'delivery_unconfirmed'};}
      return {status:status='retryable',retry_at,next_part:1};
    }
    assert.equal(cmd.resume,retry_at);
    return {status:status='published'};
  });
  try{
    await page.locator('.fs-publish').click();
    await page.locator('.fs-confirm').click();
    const note=page.locator('.fs-controls .fs-note');
    await note.filter({hasText:uncertain?'требует проверки':'отклонил часть 2'}).waitFor();
    if(process.env.SELECT_SCREENSHOTS)await page.screenshot({
      path:path.join(process.env.SELECT_SCREENSHOTS,browser.browserType().name()+'-'+status+'.png')});
    if(uncertain){
      assert.equal(await page.locator('.fs-controls button:visible').count(),0);
      assert.equal(attempts,1);
      return;
    }
    assert.deepEqual(await page.locator('.fs-controls button:visible').allTextContents(),['Продолжить публикацию']);
    await page.locator('.fs-publish').click();
    await note.filter({hasText:'отклонил часть 2'}).waitFor();
    assert.equal(await page.locator('.fs-confirm:visible').count(),0);
    retry_at=new Date(Date.now()-10000).toISOString();
    await page.locator('.fs-publish').click();
    await note.filter({hasText:'Продолжить с части 2'}).waitFor();
    assert.equal(attempts,1);
    await page.locator('.fs-confirm').click();
    await note.filter({hasText:'Опубликовано'}).waitFor();
    assert.equal(attempts,2);
  }finally{await page.close();}
}

async function retryAfterDisconnect(browser){
  let attempts=0, previews=0, status='draft';
  const page=await open(browser,375,cmd=>{
    if(cmd.action==='select_status')return {status};
    if(cmd.action==='select_preview'){
      previews++;
      return {status,channel:'@stamboi',text:'Только текст',digest:hash('preview'+previews)};
    }
    assert.equal(cmd.action,'select_publish');
    assert.equal(cmd.digest,hash('preview'+previews));
    if(++attempts===1)return {error:'select_gcc_unavailable'};
    return {status:status='published'};
  });
  try{
    await page.locator('.fs-publish').click();
    await page.locator('.fs-confirm').click();
    await page.locator('.fs-controls .fs-note').filter({hasText:'Черновик сохранён'}).waitFor();
    await page.locator('.fs-edit').click();
    assert.equal(await page.locator('.mp-edit input').inputValue(),'Сумка');
    await page.locator('.fs-cancel').click();
    assert.equal(attempts,1);
    await page.locator('.fs-publish').click();
    await page.locator('.fs-confirm').click();
    await page.locator('.fs-controls .fs-note').filter({hasText:'Опубликовано'}).waitFor();
    assert.equal(previews,2);
    assert.equal(attempts,2);
    assert.equal(await page.locator('.fs-controls button:visible').count(),0);
    console.log(browser.browserType().name(),'PASS GCC offline, editable draft, owner retry with fresh preview');
  }finally{await page.close();}
}

(async()=>{
  for(const engine of [chromium,webkit]){
    const browser=await engine.launch();
    try{
      for(const mode of ['edit','select_publish'])await check(browser,mode);
      await retryAfterDisconnect(browser);
      for(const uncertain of [false,true])await partialPublication(browser,uncertain);
      console.log(browser.browserType().name(),'PASS manual resume, early retry denied, uncertain locked');
    }
    finally{await browser.close();}
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
