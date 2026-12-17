// Shared sender and history. Independent fixture and recipient-bound private proofs.
(() => {
  'use strict';
  const utf8 = new TextEncoder();
  const maxBytes = 20 * 2048 * 4 + 1024 * 6 + 256;
  const sha = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
    typeof bytes === 'string' ? utf8.encode(bytes) : bytes)), x => x.toString(16).padStart(2, '0')).join('');
  const allowed = p => (p?.offline === true || (p?.offline === false && p.channel === 'select_v2')) && typeof p.scope === 'string' && /^[0-9a-f]{64}$/.test(p.scope);
  const require = ok => { if (!ok) throw Error('select_unverified'); };
  const labels = {
    expired: 'Срок приёма истёк', expired_after_ack: 'Обработка остановлена по сроку. Приём подтверждён',
    submitted: 'Приём не подтверждён', waiting: 'В очереди', failed: 'Ошибка обработки',
    invalid: 'Проверьте ссылку', unsupported: 'Тип не подтверждён', denied: 'Нет разрешения',
    edited: 'Ожидает проверки', partial: 'Недостаточно данных', rejected: 'Отклонено',
    unavailable: 'Источник недоступен', delivery_uncertain: 'Чтение не подтверждено',
    fixture_confirmed: 'Приватный черновик', private_confirmed: 'Приватный черновик'
  };
  const reasons = {
    feed_inactive:'Каталог магазина пока не подключён', feed_rights:'Нет действующего допуска к каталогу',
    feed_unavailable:'У магазина нет разрешённого снимка', feed_identity:'В каталоге несколько подходящих вариантов',
    feed_missing_offer:'Точная ссылка или вариант отсутствует в каталоге', media_transport:'Фото недоступно у источника',
    invalid_photo:'Фото не прошло проверку', media_limit:'Фото превышает допустимый размер',
    unverified_source:'Страница не подтвердила материал', time_limit:'Источник не ответил вовремя',
    editor_disabled:'Редактура недоступна', editor_schema:'Редактор вернул неполный ответ',
    editor_unverified_copy:'Текст не прошёл проверку',
    private_preview: 'Приватный черновик без редактуры',
    media_denied: 'Нет разрешения на фото', photo_robots_denied: 'Сайт запрещает загрузку фото',
    photo_access_denied: 'Сайт ограничил доступ к фото', photo_unavailable: 'Фото недоступно',
    photo_limit: 'Превышен лимит загрузки фото',
    photo_identity_conflict: 'Кадр не совпадает с подтверждённым',
    photo_readback_missing: 'Сохранение фото не подтверждено',
    photo_rights_unknown: 'Страница прочитана. Права на фото не подтверждены',
    out_of_stock: 'Нет в наличии', product_not_proven: 'Страница товара не подтверждена',
    selected_variant_conflict: 'Вариант товара не совпадает', product_identity_conflict: 'Товар не совпадает',
    availability_unknown: 'Наличие не подтверждено', availability_conflict: 'Сведения о наличии расходятся',
    offer_identity_conflict: 'Не подтверждена принадлежность цены', conflicting_price: 'Цены расходятся',
    canonical_conflict: 'Адрес страницы не совпадает', product_ambiguous: 'Не удалось выбрать один товар',
    price_time_unverified: 'Срок действия цены не подтверждён', unconfirmed_price: 'Цена не подтверждена',
    missing_price: 'Цена не указана', conditional_price: 'Указана только цена с условием',
    source_review_required: 'Чтение источника не согласовано', read_denied: 'Нет разрешения на чтение',
    robots_disallowed: 'Сайт запрещает чтение страницы', redirect_denied: 'Переход на другую страницу запрещён',
    host_unavailable: 'Чтение сайта остановлено', page_unavailable: 'Страница недоступна',
    access_challenge: 'Требуется подтверждение доступа', access_restricted: 'Сайт ограничил доступ',
    visible_price_conflict: 'Цены расходятся', missing_photo: 'Нет подтверждённого фото',
    missing_body: 'Нет текста статьи', article_body_ambiguous: 'Текст статьи неоднозначен',
    product_history: 'Товар уже в истории', editor_outcome_unknown: 'Результат редактуры неизвестен',
    timeout: 'Превышено время ожидания', http_503: 'Источник временно недоступен'
  };
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = 'fs-' + cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function button(cls, text) {
    const b = el('button', cls, text);
    b.type = 'button';
    return b;
  }
  function revoke(blobs) { blobs.forEach(url => URL.revokeObjectURL(url)); }

  async function localImage(bytes, photo, alt, blobs) {
    const img = el('img');
    img.alt = alt;
    const src = URL.createObjectURL(new Blob([bytes], {type:'image/jpeg'}));
    blobs.push(src);
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
      img.src = src;
    });
    require(img.naturalWidth === photo.width && img.naturalHeight === photo.height);
    return img;
  }

  async function readPreview(profile, id, row, blobs) {
    const {scope, offline} = profile;
    const {body, binding, jpeg} = row.draft;
    const value = JSON.parse(body);
    const factsOnly = value.version === 'select_link_facts_v1';
    if (factsOnly) {
      const r = row.draft.receipt;
      require(value.offline === offline && r.offline === offline && value.recipient === scope &&
        r.recipient === scope && r.version === value.version && r.sha256 === await sha(body) &&
        r.request_sha256 === value.request_sha256 && /^[a-f0-9]{64}$/.test(value.request_sha256) &&
        value.facts.url === row.url && value.status === row.status && value.evidence.by_link === true &&
        Number.isSafeInteger(value.observed) && Number.isSafeInteger(r.expires) && value.expires === r.expires &&
        value.observed < value.expires && (offline || Date.now() < value.expires * 1000) &&
        !value.photo && !value.photos && !value.files && jpeg === null);
    } else require(offline === true && value.offline === true && value.version === 'select_preview_v1');
    require(await sha(JSON.stringify([scope, id, row.index, await sha(body)])) === binding &&
      value.accepted === false &&
      value.storage_allowed === false && value.publication_allowed === false &&
      value.index === row.index && value.url === row.url && value.reason === row.reason);
    const f = value.facts, photo = value.photo, url = new URL(row.url);
    const news = factsOnly && f.kind === 'news';
    if (news) require(!photo && f.source === url.hostname && (f.published_at === null ||
      (typeof f.published_at === 'string' && Number.isFinite(Date.parse(f.published_at)))));
    require(url.protocol === 'https:' && !url.username && !url.password && (news || f.sku) && f.name &&
      (!f.price_rub || f.currency === 'RUB') && Boolean(photo) === (row.reason === 'private_preview'));
    const card = el('div', 'preview'), copy = el('div', 'copy');
    if (photo) {
      require(row.status === 'partial' && photo.profile === 'moda_product' && jpeg.length <= 506668);
      const bytes = Uint8Array.from(atob(jpeg), c => c.charCodeAt(0));
      require(bytes.length === photo.bytes && await sha(bytes) === photo.jpeg_sha256);
      const img = await localImage(bytes, photo, f.name + ' · ' + f.sku, blobs);
      const gallery = el('div', 'gallery');
      gallery.append(img);
      card.append(gallery);
    } else require(jpeg === null);
    const link = el('a', 'source', 'Открыть источник ↗');
    link.href = row.url;
    link.rel = 'noopener noreferrer';
    link.target = '_blank';
    const meta = news ? ['Новость', f.source, f.published_at ?
      'Опубликовано ' + f.published_at.slice(0,10).split('-').reverse().join('.') : 'Дата публикации не подтверждена']
      : [f.sku, f.color, f.price_rub && f.price_rub + ' ₽',
      ...f.conditional_rub.map(p => p + ' ₽ при условии'),
      f.availability === 'InStock' ? 'В наличии' : f.availability === 'BackOrder' ? 'Под заказ' : ''];
    if (factsOnly) {
      meta.unshift('Без фото');
      if (!news && !f.price_rub) meta.push('Цена не подтверждена');
      meta.push('Проверено ' + new Date(value.observed * 1000)
        .toLocaleDateString('ru-RU', {timeZone:'Europe/Moscow'}));
    }
    copy.append(el('div', 'meta', meta.filter(Boolean).join(' · ')), el('h3', '', f.name), link);
    card.append(copy);
    return card;
  }

  async function readCard(profile, id, row, blobs) {
    const {scope, offline} = profile, observed = row.status === 'private_confirmed';
    const {receipt:r, body, manifest, binding} = row.draft;
    if (observed) {
      require(r.version === 'select_private_receipt_v1' && r.offline === offline && r.recipient === scope &&
        Number.isSafeInteger(r.expires) && (offline || Date.now() < r.expires * 1000));
    } else require(offline === true && r.offline === true && r.version === 'select_fixture_receipt_v1');
    require(
      await sha(body) === r.sha256 && await sha(manifest) === r.manifest_sha256 &&
      await sha(JSON.stringify([scope, id, row.index, r.card_id, r.sha256])) === binding);
    const {manifest:m, files} = JSON.parse(body);
    require(JSON.stringify(m) === JSON.stringify(JSON.parse(manifest)) &&
      m.version === (observed ? 'select_private_v1' : 'select_local_v1') &&
      m.mode === 'private_fashion_select' && m.offline === offline &&
      m.publication_status === 'unpublished' && m.storage_allowed === (observed && !offline) &&
      m.publication_allowed === false &&
      m.url === row.url && m.facts.url === row.url && m.index === row.index && m.card_id === r.card_id &&
      m.references.item_id === r.card_id && m.references.format === m.format &&
      m.references.group_id === m.group_id && await sha(JSON.stringify([m.group_id, row.index])) === r.card_id &&
      m.photos.length === Object.keys(files).length);
    const url = new URL(m.url), moda = m.format === 'select_moda', f = m.facts;
    if (observed) require(moda && Number.isSafeInteger(m.observed) && m.observed < m.expires &&
      m.photos.every(p => p.local_only === offline) && m.recipient === scope && m.expires === r.expires &&
      m.request_sha256 === r.request_sha256 && /^[a-f0-9]{64}$/.test(m.request_sha256) &&
      m.rights.private_copy === true && m.rights.private_display === true && m.rights.transfer === false &&
      m.rights.publish === false && f.sku && f.variant_id && f.color && f.availability === 'InStock' &&
      f.currency === 'RUB' && m.photos.length >= 2 && m.photos.length <= 3);
    require(url.protocol === 'https:' && !url.username && !url.password &&
      (moda ? m.currency === 'RUB' && f.price_rub != null && m.photos.length :
        m.format === 'select_fashion_daily' && m.date === f.published_at));
    const card = el('div', 'card'), copy = el('div', 'copy'), gallery = el('div', 'gallery');
    const seen = new Set();
    for (const p of m.photos) {
      const bytes = Uint8Array.from(atob(files[p.jpeg_sha256]), c => c.charCodeAt(0));
      require(!seen.has(p.jpeg_sha256) && p.owner === row.url && await sha(bytes) === p.jpeg_sha256);
      seen.add(p.jpeg_sha256);
      const img = await localImage(bytes, p, f.name || m.title, blobs);
      gallery.append(img);
    }
    const meta = moda ? ['Товар', f.shop, f.price_rub + ' ₽', f.sku, f.color] :
      ['Новость', f.source, f.published_at ? 'Опубликовано ' + f.published_at : 'Дата публикации неизвестна'];
    if (observed) meta.push('Проверено ' + new Date(m.observed * 1000)
      .toLocaleDateString('ru-RU', {timeZone:'Europe/Moscow'}));
    const link = el('a', 'source', 'Открыть источник ↗');
    link.href = m.url;
    link.rel = 'noopener noreferrer';
    link.target = '_blank';
    copy.append(el('div', 'meta', meta.filter(Boolean).join(' · ')), el('h3', '', m.title),
      el('p', '', m.text), link);
    if (seen.size) card.append(gallery);
    card.append(copy);
    return card;
  }

  function deadline(profile,m){
    if(profile.permanent===true && profile.accountScope && profile.until===null &&
       (m.expires===null || (!m.official && Number.isSafeInteger(profile.previousEnd) &&
         profile.previousEnd===m.expires && m.observed<m.expires)))return null;
    require(Number.isSafeInteger(m.expires) && m.observed<m.expires && Date.now()<m.expires*1000);
    return m.expires;
  }

  async function readObject(api, profile, id, row, edits) {
    require(!profile.offline && /^[0-9a-f]{64}$/.test(row.fingerprint));
    const reply = await api.card(id, row.index, row.fingerprint);
    require(allowed(reply) && !reply.offline && reply.scope===profile.scope &&
      typeof reply.body==='string' && await sha(reply.body)===row.fingerprint);
    const m=JSON.parse(reply.body), f=m.facts, url=new URL(row.url);
    require(m.recipient===profile.scope && m.request_id===id &&
      m.index===row.index && m.url===row.url && f.url===row.url && url.protocol==='https:' &&
      !url.username && !url.password && !url.port && !url.hash && m.publication_allowed===false &&
      /^[a-f0-9]{64}$/.test(m.source_sha256) && /^[a-f0-9]{64}$/.test(m.request_sha256) &&
      Number.isSafeInteger(m.observed) && m.observed>0 && m.observed*1000<=Date.now()+60000 &&
      Array.isArray(m.photos) && m.photos.length<=3 && !!m.photos.length!==!!m.media_reason);
    deadline(profile,m);
    const news=f.kind==='news';
    require(news ? f.source : f.kind==='product' && /^[A-Z]{3}$/.test(f.currency) &&
      /^\d+(?:\.\d+)?$/.test(f.price) && Number(f.price)>0 && (f.currency!=='RUB'||f.price===f.price_rub));
    if(edits)edits.copy=reply.copy;
    return m;
  }

  function prose(copy,m){
    copy.append(el('h3','headline',m.title));
    for(const paragraph of m.body.split(/\n\n+/))copy.append(el('p','paragraph',paragraph));
  }

  async function editorial(api, profile, id, row, rows, blobs) {
    const edits={};
    const m=await readObject(api,profile,id,row,edits);
    const products=[m];
    const group=m.version==='select_group_v4';
    require((group || m.version==='select_card_v3') && typeof m.title==='string' && m.title.trim() &&
      typeof m.body==='string' && m.body.trim() && !('parent' in m));
    const links=rows.filter(r=>r.status==='editorial_member' && r.parent===row.index);
    const card=el('div','card');
    card.classList.add('fs-editorial');
    if(!group){
      require(!links.length && !('members' in m));
    }else{
      require(m.facts.kind==='product' && links.length>0 && links.length===m.members.length &&
        new Set([m.url,...links.map(r=>r.url)]).size===links.length+1);
      card.classList.add('fs-selection');
      for(const [i,link] of links.entries()){
        const ref=m.members[i];
        require(link.index>row.index && ref.index===link.index && ref.url===link.url &&
          ref.fingerprint===link.fingerprint);
        const part=await readObject(api,profile,id,link);
        require(part.version==='select_piece_v4' && part.facts.kind==='product' && part.parent===m.index &&
          part.request_sha256===m.request_sha256 && (profile.permanent===true || part.expires===m.expires) &&
          !('title' in part || 'body' in part || 'members' in part));
        products.push(part);
        require(!('cover' in part));
      }
    }
    if(m.facts.kind==='news')await renderNews(card,m,blobs);
    else await renderProducts(card,products,blobs);
    if(profile.accountScope){
      const address={id,index:row.index,fingerprint:row.fingerprint};
      const {copy}=edits;
      require(Number.isSafeInteger(copy.revision) && copy.revision>=0 &&
        (!copy.revision || typeof copy.title==='string' && typeof copy.body==='string'));
      const publishable=profile.permanent!==true || products.every(p=>p.facts.kind==='product' &&
        p.price_source?.kind==='catalog' && (p.official?.publication===true ||
          (!p.official && p.expires===profile.previousEnd && !p.photos.length)));
      await copyEditor(card,api,profile,address,m,copy,products,publishable);
    }
    const limits=[profile.until,...products.map(p=>deadline(profile,p))].filter(Number.isSafeInteger);
    return {card,expires:limits.length?Math.min(...limits):null};
  }

  async function framesFor(m,gallery,blobs){
    const seen=new Set();
    for(const photo of m.photos){
      const bytes=Uint8Array.from(atob(photo.jpeg), c=>c.charCodeAt(0));
      require(photo.owner===m.url && photo.profile==='moda_product' && bytes.length===photo.bytes &&
        bytes[0]===255 && bytes[1]===216 && photo.width>=300 && photo.height>=300 &&
        photo.width<=photo.original_width && photo.height<=photo.original_height &&
        !seen.has(photo.jpeg_sha256) && await sha(bytes)===photo.jpeg_sha256);
      seen.add(photo.jpeg_sha256);
      if(seen.size===1 || m.facts.kind==='news'){
        const image=await localImage(bytes,photo,m.facts.name,blobs);
        image.dataset.digest=photo.jpeg_sha256;
        gallery.append(image);
      }
    }
  }

  function sourceLink(m,label){
    const link=el('a','source',label);
    link.href=m.url;
    link.rel='noopener noreferrer';
    link.target='_blank';
    return link;
  }

  async function renderNews(card,m,blobs){
    const f=m.facts, copy=el('div','copy'), gallery=el('div','gallery');
    require(!m.price_source && !m.cover);
    await framesFor(m,gallery,blobs);
    if(m.photos.length)card.append(gallery);
    const byline=['Новость',f.source,f.published_at?.slice(0,10).split('-').reverse().join('.')];
    copy.append(el('div','meta',byline.filter(Boolean).join(' · ')));
    copy.append(el('div','facts','Проверено '+new Date(m.observed*1000)
      .toLocaleString('ru-RU',{timeZone:'UTC',dateStyle:'short',timeStyle:'short'})+' UTC'));
    prose(copy,m);
    if(m.media_reason)copy.append(el('div','facts',reasons[m.media_reason]||'Без фотографии'));
    copy.append(sourceLink(m,'Открыть источник ↗'));
    card.append(copy);
  }

  const amount=(cents,code)=>new Intl.NumberFormat('ru-RU',{
    minimumFractionDigits:cents%100?2:0,maximumFractionDigits:2
  }).format(cents/100)+' '+(code==='RUB'?'₽':code);

  async function renderProducts(card,products,blobs){
    const [first]=products, gallery=el('div','gallery'), copy=el('div','copy'), list=el('div','products');
    const codes=new Set(), details=el('details','provenance');
    details.append(el('summary','','Данные товаров'));
    let total=0, priced=true;
    card.classList.add('fs-products-card');
    prose(copy,{...first,body:first.body.replace(/\n\nЦены по каталогу \([^\n]+\)\. Текущие цены и наличие не проверялись\.$/u,'')});
    for(const [index,m] of products.entries()){
      const f=m.facts, source=m.price_source;
      if(source)require(source.kind==='catalog' && source.live===false && source.sha256===m.source_sha256 &&
        Number.isFinite(source.generated) && source.generated>0 && source.generated<=m.observed);
      await framesFor(m,gallery,blobs);
      const row=el('div','product-line'), cents=Math.round(Number(f.price)*100);
      row.append(sourceLink(m,f.name),' — '+(f.shop||new URL(m.url).hostname));
      codes.add(f.currency);
      if(Number.isSafeInteger(cents) && cents>0 && cents/100===Number(f.price)){
        row.append(' — ',el('span','price',amount(cents,f.currency)));
        total+=cents;
      }else priced=false;
      list.append(row);
      const when=new Date((source?.generated ?? m.observed)*1000);
      const facts=[(source?'Каталог от ':'Проверено ')+when.toLocaleString('ru-RU',
        {timeZone:'UTC',dateStyle:'short',timeStyle:'short'})+' UTC',f.color,f.material,
        f.sku && 'Арт. '+f.sku,f.variant_id && 'Вариант '+f.variant_id,f.product_id && 'ID '+f.product_id,
        f.gtin13 && 'GTIN '+f.gtin13,...(f.conditional_rub||[]).map(v=>v+' ₽ при условии'),
        ['OutOfStock','SoldOut','Discontinued'].includes(f.availability) && 'Нет в наличии',
        m.media_reason && (reasons[m.media_reason]||'Без фотографии')];
      details.append(el('div','facts',(index+1)+'. '+facts.filter(Boolean).join(' · ')));
    }
    const cover=first.cover;
    if(cover!==undefined){
      const sources=products.map(p=>p.photos[0]?.jpeg_sha256);
      require(products.length>=2 && products.length<=6 && sources.every(Boolean) &&
        JSON.stringify(sources)===JSON.stringify(cover.sources) && cover.width===1080 && cover.height===1350 &&
        cover.bytes<=900000 && cover.jpeg.length===4*Math.ceil(cover.bytes/3));
      const bytes=Uint8Array.from(atob(cover.jpeg),ch=>ch.charCodeAt(0));
      require(bytes.length===cover.bytes && await sha(bytes)===cover.jpeg_sha256);
      const image=await localImage(bytes,cover,'Подборка целиком',blobs);
      image.dataset.digest=cover.jpeg_sha256;
      gallery.prepend(image);
    }
    if(priced && codes.size===1 && Number.isSafeInteger(total))
      list.append(el('strong','total','Итого: '+amount(total,[...codes][0])));
    if(gallery.childElementCount)card.append(gallery);
    copy.append(list,details);
    card.append(copy);
  }

  function publicationCopy(message,html,products){
    const parsed=new DOMParser().parseFromString(html,'text/html');
    let index=0;
    for(const part of parsed.body.childNodes){
      if(part.nodeType===3){
        // Keep a price on one line without altering the approved Telegram text.
        const chunks=part.textContent.split(/(\b\d{1,3}(?: \d{3})*(?:,\d{2})? (?:₽|[A-Z]{3}\b))/g);
        chunks.forEach((value,i)=>message.append(i%2?el('span','price',value):value));
      }
      else if(part.nodeName==='B')message.append(el('strong','',part.textContent));
      else{
        const m=products[index++];
        require(part.nodeName==='A' && m && part.getAttribute('href')===m.url && part.textContent===m.facts.name);
        message.append(sourceLink(m,part.textContent));
      }
    }
    require(index===products.length);
  }

  // GCC's Select registry and active feed domains. A directory link grants no read or photo rights.
  const shops = [
    ['2MOOD','2moodstore.com'],['GATE31','www.gate31.ru'],['SELA','www.sela.ru'],['ASKENT','askent.ru'],
    ['The Cultt','thecultt.com'],['Bestwatch','www.bestwatch.ru'],['Glasseslit','www.glasseslit.com'],
    ['ZARINA','zarina.ru'],['Befree','befree.ru'],['LOVE REPUBLIC','loverepublic.ru'],['Lamoda','www.lamoda.ru']
  ];
  function directory(){
    const section=el('section','shops'), line=el('div','bar'), list=el('div','stores');
    const toggle=button('directory','Все магазины');
    line.append(el('strong','','Магазины'),toggle);
    section.append(line,list,el('small','hint','Можно вставить и другую точную ссылку. Доступность проверим для каждого материала.'));
    list.id='fsStores';
    toggle.setAttribute('aria-controls',list.id);
    for(const [name,host] of shops){
      const a=el('a','store',name);
      a.href='https://'+host+'/';
      a.target='_blank';
      a.rel='noopener noreferrer';
      list.append(a);
    }
    function expand(open){
      toggle.setAttribute('aria-expanded',String(open));
      toggle.textContent=open?'Свернуть':'Все магазины';
      list.classList.toggle('fs-all',open);
      Array.from(list.children).forEach((a,i)=>{a.hidden=!open && i>=4;});
    }
    expand(false);
    toggle.onclick=()=>expand(toggle.getAttribute('aria-expanded')!=='true');
    return section;
  }

  async function copyEditor(card,api,profile,address,m,saved,products,publishable){
    const controls=el('div','controls'), status=el('div','note');
    const edit=button('edit','Редактировать'), publish=button('publish','Опубликовать в Telegram'), reject=button('reject','Отклонить');
    const fields=el('div','fields');
    // My Space supplies the same form component used by Moda. Local GCC keeps its existing adapter.
    const shared=api.copyFields?await api.copyFields({titleLimit:200,bodyLimit:6000,rows:7,bodyLabel:'Текст',
      titleClass:'ep-editor mp-title fs-edit-title',bodyClass:'ep-editor mp-advice fs-edit-body',wrapClass:'mp-edit'}):null;
    const title=shared?.title??el('input','edit-title'), body=shared?.body??el('textarea','edit-body');
    const canReject=profile.canPublish&&typeof api.moderation==='function';
    let terminal=false, retry=null;
    const save=button('save','Сохранить'), cancel=button('cancel','Отмена');
    const approval=el('div','approval'), confirm=button('confirm','Подтвердить публикацию'), back=button('back','Отмена');
    const message=el('p','publication-text');
    status.setAttribute('role','status');
    title.setAttribute('aria-label','Заголовок');
    body.setAttribute('aria-label','Текст');
    title.maxLength=200;
    body.maxLength=6000;
    body.rows=7;
    const original=m.body.replace(/\n\nЦены по каталогу \([^\n]+\)\. Текущие цены и наличие не проверялись\.$/u,'');
    const values=()=>({title:saved.title??m.title,body:saved.body??original});
    fields.append(...(shared?[shared.root]:[title,body]),el('small','hint','Меняйте только авторский текст. Цены, ссылки и характеристики сохраняются отдельно.'),save,cancel);
    const previewImages=el('div','gallery');
    approval.append(previewImages,message,confirm,back);
    controls.append(edit);
    if(canReject)controls.append(reject);
    if(profile.canPublish && publishable)controls.append(publish);
    controls.append(fields,approval);
    controls.append(status);
    card.append(controls);
    function close(){
      fields.hidden=approval.hidden=true;
      edit.hidden=reject.hidden=terminal||!!retry;
      publish.hidden=terminal;
      publish.textContent=retry?'Продолжить публикацию':'Опубликовать в Telegram';
      if(retry&&!terminal)status.textContent='Telegram отклонил часть '+(retry.next_part+1)+
        '. Продолжить можно с '+new Date(retry.retry_at).toLocaleString('ru-RU')+'.';
      card.removeAttribute('data-editing');
    }
    function render(){
      const heading=card.querySelector('.fs-headline'), copy=heading.parentNode;
      copy.querySelectorAll('.fs-paragraph').forEach(p=>p.remove());
      heading.textContent=values().title;
      let after=heading;
      for(const text of values().body.split(/\n\n+/)){
        const p=el('p','paragraph',text);
        after.after(p);
        after=p;
      }
    }
    close();
    render();
    edit.onclick=()=>{
      if(edit.disabled||terminal||retry)return;
      card.dataset.editing='true';
      edit.hidden=publish.hidden=reject.hidden=true;
      title.value=values().title;
      body.value=values().body;
      status.textContent='';
      fields.hidden=false;
      title.focus();
    };
    cancel.onclick=back.onclick=close;
    function decision(state,info){
      if(state==='draft')return;
      if(state==='retryable'){
        require(Number.isFinite(Date.parse(info.retry_at))&&Number.isInteger(info.next_part)&&info.next_part>=0);
        retry=info;
        close();
        confirm.disabled=back.disabled=publish.disabled=false;
        return;
      }
      if(['rejected','published','publishing','uncertain','failed'].includes(state)){
        terminal=true;close();
        status.textContent={rejected:'Отклонено',published:'Опубликовано в Telegram',publishing:'Отправка выполняется',uncertain:'Отправка требует проверки',failed:'Публикация требует проверки'}[state];
      }
    }
    async function refreshDecision(){
      if(!canReject)return false;
      try{
        const reply=await api.moderation({...address,action:'select_status'});
        require(['draft','retryable','rejected','published','publishing','uncertain','failed'].includes(reply.status));
        decision(reply.status,reply);
        return true;
      }catch{return false;}
    }
    if(canReject){
      edit.disabled=publish.disabled=reject.disabled=true;
      if(await refreshDecision())edit.disabled=publish.disabled=reject.disabled=terminal;
      else status.textContent='Не удалось проверить статус. Обновите список.';
      reject.onclick=async()=>{
        if(reject.disabled||terminal||retry||!window.confirm('Отклонить подборку? Она останется в истории, публикация будет закрыта.'))return;
        edit.disabled=publish.disabled=reject.disabled=true;
        try{
          const reply=await api.moderation({...address,action:'select_reject',confirm:true});
          require(reply.status==='rejected');
          decision(reply.status,reply);
        }catch{
          await refreshDecision();
          if(!terminal)status.textContent='Отклонение не подтверждено. Обновите список.';
        }
      };
    }
    save.onclick=async()=>{
      if(save.disabled||terminal||retry)return;
      const change={title:title.value.trim(),body:body.value.trim()};
      if(!change.title||!change.body||/[\d<>@₽$€]|https?[:/]|www\.|рубл|наличи|артикул|\b(rub|usd|eur)\b/iu.test(change.title+' '+change.body)){
        status.textContent='Заполните заголовок и текст без чисел, цен, артикулов и ссылок.';
        return;
      }
      save.disabled=cancel.disabled=title.disabled=body.disabled=true;
      try{
        const reply=await api.edit({...address,...change,revision:saved.revision});
        require(reply.copy.revision===saved.revision+1&&reply.copy.title===change.title&&reply.copy.body===change.body);
        saved=reply.copy;
        render(); close();
        status.textContent='Сохранено';
      }catch{
        // The edit endpoint intentionally does not expose the publication ledger.
        await refreshDecision();
        if(!terminal)status.textContent='Сохранение не подтверждено. Скопируйте правки и обновите список.';
      }
      finally{save.disabled=cancel.disabled=title.disabled=body.disabled=false;}
    };
    publish.onclick=async()=>{
      if(publish.disabled||terminal)return;
      publish.disabled=edit.disabled=reject.disabled=true;
      status.textContent='Проверяем права…';
      try{
        const preview=await api.publication({...address,action:'select_preview',revision:saved.revision});
        require(preview.channel==='@stamboi'&&/^[a-f0-9]{64}$/.test(preview.digest)&&preview.text);
        status.textContent='';
        if(preview.status==='retryable'){
          decision(preview.status,preview);
          if(Date.now()<Date.parse(preview.retry_at))return;
          status.textContent='Продолжить с части '+(preview.next_part+1)+'. Доставленные части повторно не отправятся.';
        }else if(preview.status!=='draft'||retry){
          decision(preview.status);
          if(!terminal)status.textContent='Проверьте доставку. Повторная отправка закрыта.';
          return;
        }
        edit.hidden=publish.hidden=reject.hidden=true;
        card.dataset.editing='true';
        approval.hidden=false;
        const images=card.querySelectorAll(':scope > .fs-gallery img');
        const photos=profile.permanent===true ? Array.from(images,image=>image.dataset.digest) : [];
        if(profile.permanent===true)require(JSON.stringify(photos)===JSON.stringify(preview.photos));
        previewImages.replaceChildren();
        if(photos.length){
          require(images.length===photos.length);
          for(const image of images)previewImages.append(image.cloneNode());
        }
        previewImages.hidden=!photos.length;
        message.textContent='Telegram · '+preview.channel+(photos.length?' · фото '+photos.length:' · только текст')+
          (preview.parts>1?' · сообщений '+preview.parts:'')+'\n\n';
        if(preview.format==='HTML')publicationCopy(message,preview.text,products);
        else message.append(preview.text);
        confirm.onclick=async()=>{
          if(confirm.disabled||terminal)return;
          confirm.disabled=back.disabled=true;
          try{
            const sent=await api.publication({...address,action:'select_publish',revision:saved.revision,
              digest:preview.digest,channel:preview.channel,confirm:true,
              ...(preview.status==='retryable'?{resume:preview.retry_at}:{})});
            if(sent.status==='retryable'){decision(sent.status,sent);return;}
            require(sent.status==='published');
            decision('published');
            status.textContent='Опубликовано в Telegram · '+preview.channel;
          }catch(error){
            const refreshed=await refreshDecision();
            if(terminal||(refreshed&&retry))return;
            if(error.message==='select_gcc_unavailable'||error.message==='select_sources_changed'){
              close();
              confirm.disabled=back.disabled=false;
              status.textContent=error.message==='select_gcc_unavailable'
                ?'GCC не подтвердил права. Черновик сохранён. Повторите отправку после восстановления связи.'
                :'Права или версия карточки изменились. Обновите карточку. Отправки не было.';
              return;
            }
            decision('uncertain');
            status.textContent='Доставка не подтверждена. Проверьте журнал публикаций.';
          }
          close();
          publish.disabled=true;
        };
      }catch{
        await refreshDecision();
        if(!terminal)status.textContent='Публикация недоступна. Обновите карточку и проверьте доступ к источникам.';
      }
      finally{publish.disabled=edit.disabled=reject.disabled=false;}
    };
  }

  function mount(root, profile, api) {
    require(allowed(profile));
    const scope = profile.scope, key = 'fashion-select.v2.' + (profile.accountScope||scope);
    const pane = el('div', 'pane'), form = el('div', 'form'), fields = el('div', 'inputs');
    const count = el('output', 'count'), add = button('add', '+ Добавить ссылку');
    const paste = button('paste','Вставить'), actions = el('div', 'bar');
    const send = button('send', 'Создать подборку'), note = el('div', 'note'), error = el('div', 'error');
    const head = el('div', 'bar'), bar = el('div', 'bar'), reload = button('reload', 'Обновить');
    const history = el('div', 'history');
    let closed = false, busy = false, pending = null, serial = 0, blobs = [];
    let lines = [''], pasteError = '', generation = 0;
    count.setAttribute('aria-live', 'polite');
    error.setAttribute('role', 'alert');
    note.setAttribute('role', 'status');
    head.append(el('strong', '', 'Ссылки'), count);
    paste.setAttribute('aria-label','Вставить ссылки из буфера обмена');
    actions.append(add, paste);
    form.append(head, fields, actions, error, send, note);
    form.append(el('small','hint','Галочка означает, что формат ссылки верный. Товары и новости проверим при создании подборки.'));
    bar.append(el('strong', '', 'Мои подборки'), reload);
    pane.append(form, directory(), bar, history);
    root.replaceChildren(pane);
    try {
      const saved = JSON.parse(sessionStorage.getItem(key));
      if (saved) {
        const restored=Array.isArray(saved.lines)?saved.lines:String(saved.links||'').split('\n');
        if(restored.length && restored.every(s=>typeof s==='string'))lines=restored;
        // A pending packet must replay byte for byte, including any legacy optional fields.
        pending = saved.pending || null;
      }
    } catch { note.textContent = 'Хранилище вкладки недоступно.'; }
    function save() {
      try {
        sessionStorage.setItem(key, JSON.stringify({lines, pending}));
        return true;
      } catch {
        note.textContent = 'Не удалось сохранить ввод в этой вкладке.';
        return false;
      }
    }
    function packet(id) {
      return {version:2, request_id:id, urls:lines.map(s=>s.trim()).filter(Boolean)};
    }
    function syntax(value) {
      try {
        const u=new URL(value);
        return /^https:\/\/[^/?#@\s:]+(?:[/?#]|$)/.test(value) && !u.username && !u.password &&
          u.hostname.includes('.') && !/^[0-9.]+$/.test(u.hostname) && !/[\s\\\u0000-\u001f\u007f]|%(?![\da-f]{2})/i.test(value);
      } catch { return false; }
    }
    function update() {
      const sample = packet('0'.repeat(32)), n = sample.urls.length;
      count.textContent = n + '/20';
      let invalid=0;
      lines.forEach((s,i)=>{
        const value=s.trim(), ok=value&&syntax(value), row=fields.children[i];
        const state=row.querySelector('.fs-check');
        state.textContent=value?(ok?'✓':'!'):'';
        state.title=value?(ok?'Верный формат URL':'Проверьте ссылку HTTPS'):'';
        state.setAttribute('aria-label',state.title);
        row.querySelector('input').setAttribute('aria-invalid',String(!!value&&!ok));
        if(value&&!ok&&!invalid)invalid=i+1;
      });
      add.disabled=lines.length>=20;
      error.textContent = pasteError || (n > 20 ? 'Можно отправить до 20 ссылок. Удалите лишние строки.' :
        invalid ? 'Проверьте ссылку №'+invalid+'. Нужен полный адрес https://…' :
        utf8.encode(JSON.stringify(sample)).length > maxBytes ? 'Превышен размер заявки. Проверьте длину строк.' : '');
      send.disabled = busy || pending?.blocked || (!pending && (!!error.textContent || !n));
      send.textContent = busy ? 'Отправляем…' : pending?.blocked ? 'Остановлено' : pending ? 'Повторить отправку' : 'Создать подборку';
    }
    function changed() {
      generation++;
      pasteError='';
      if (!busy && !pending) note.textContent = '';
      save();
      update();
    }
    function insert(text,index) {
      if(closed)return;
      // Preserve the original URL bytes, including case, query order and percent escapes.
      const urls=Array.from(text.matchAll(/(?:^|[\s«("'<>])((?:https?|ftp):\/\/[^\s<>"«»]+)/giu),m=>{
        const url=m[1];
        return url.includes('?')?url:url.replace(/[.,;!]+$/,'').replace(/\)$/,s=>url.includes('(')?s:'');
      });
      if(!urls.length || urls.some(u=>!syntax(u))){
        pasteError=urls.length?'Проверьте адреса. Вставьте полные ссылки https://…':'В тексте нет ссылки. Скопируйте адрес https://…';
        update();
        return;
      }
      const next=lines.slice();
      next.splice(index,1,...urls);
      const n=next.filter(s=>s.trim()).length;
      if(n>20){
        pasteError='Вставка отменена. Получится '+n+' из 20 ссылок. Вставьте меньше за один раз.';
        update();
        return;
      }
      lines=next.length>20?next.filter(s=>s.trim()):next;
      renderInputs();
      changed();
    }
    function renderInputs(focus) {
      fields.replaceChildren();
      lines.forEach((s,i)=>{
        const row=el('div','entry'), number=el('span','ordinal',String(i+1));
        const input=el('input','links'), check=el('span','check'), remove=button('remove','×');
        input.type='text';
        input.inputMode='url';
        input.value=s;
        input.placeholder='Вставьте ссылку';
        input.setAttribute('aria-label','Ссылка '+(i+1));
        input.spellcheck=false;
        input.autocomplete='off';
        input.autocapitalize='off';
        input.setAttribute('autocorrect','off');
        input.onpaste=event=>{
          const text=event.clipboardData?.getData('text/plain');
          if(text!=null){event.preventDefault();insert(text,i);}
        };
        input.oninput=()=>{
          if(/\s/.test(input.value.trim()) && /https?:\/\//i.test(input.value)){
            const text=input.value;
            input.value=lines[i];
            insert(text,i);
            return;
          }
          lines[i]=input.value;
          changed();
        };
        remove.setAttribute('aria-label','Удалить ссылку '+(i+1));
        remove.onclick=()=>{
          lines.splice(i,1);
          if(!lines.length)lines.push('');
          renderInputs(Math.min(i,lines.length-1));
          changed();
        };
        row.append(number,input,check,remove);
        fields.append(row);
      });
      if(focus!=null)fields.children[focus].querySelector('input').focus();
    }
    add.onclick=()=>{
      if(lines.length>=20)return;
      lines.push('');
      renderInputs(lines.length-1);
      changed();
    };
    paste.onclick=async()=>{
      const before=generation;
      try {
        const text=await navigator.clipboard.readText();
        if(before!==generation || closed)return;
        const i=lines.findIndex(s=>!s.trim());
        insert(text,i<0?lines.length:i);
      } catch {
        if(!closed)note.textContent='Нажмите на поле ссылки и выберите «Вставить».';
      }
    };
    renderInputs();
    save();

    function expire() {
      pending = null;
      note.textContent = 'Срок приёма истёк. Ввод сохранён. Нажмите «Создать подборку» для новой заявки.';
      save();
      update();
    }
    function settle(snap, ack) {
      const sent = snap.packet;
      if (ack.status === 'expired' && ack.job_id === null) {
        expire();
        return;
      }
      if (ack.status === 'queued' && /^[a-f0-9]{64}$/.test(ack.job_id)) {
        const submitted=snap.lines || snap.links.split('\n');
        lines=lines.filter((value,i)=>value.trim() && value!==submitted[i]);
        if(!lines.length)lines=[''];
        pasteError='';
        generation++;
        renderInputs();
        note.textContent = 'Заявка принята. Статусы ниже.';
      } else {
        require(ack.status === 'rejected' && !ack.job_id);
        note.textContent = 'Нет подходящих ссылок. Проверьте строки ниже.';
      }
      pending = null;
      save();
      update();
    }
    let timer, expiryTimer, observer, polls = 0, pages = 1;
    const more=button('more','Показать ещё');
    pane.append(more);
    more.hidden=true;
    more.onclick=()=>{pages++;void refresh();};
    function observe(cards,version) {
      observer?.disconnect();
      clearTimeout(expiryTimer);
      if(!cards.size)return;
      let earliest=Infinity;
      const current=()=>!closed && serial===version;
      const load=async item=>{
        const {id,row,rows,badge}=cards.get(item), images=[];
        try {
          const {card,expires}=await editorial(api,profile,id,row,rows,images);
          if(!current())return revoke(images);
          require(expires===null || Date.now()<expires*1000);
          blobs.push(...images);
          item.append(card);
          badge.textContent=images.length?'Приватная карточка':'Карточка без фото';
          badge.classList.add('fs-ok');
          if(expires!==null && expires<earliest){
            earliest=expires;
            clearTimeout(expiryTimer);
            expiryTimer=setTimeout(()=>{if(current()){history.replaceChildren();revoke(blobs);void refresh();}},
              Math.min(2147483647,expires*1000-Date.now()));
          }
        } catch {
          revoke(images);
          if(current())badge.textContent='Карточка недоступна. Обновите список.';
        }
      };
      observer=new IntersectionObserver(entries=>{
        if(!current())return;
        for(const entry of entries)if(entry.isIntersecting){
          observer.unobserve(entry.target);
          void load(entry.target);
        }
      },{root:root.closest('#selectSpace'),rootMargin:'500px'});
      // A fixed PWA scroller can clip the first card before the viewport observer fires.
      const first=cards.keys().next().value;
      void load(first);
      for(const item of cards.keys())if(item!==first)observer.observe(item);
    }
    async function refresh() {
      clearTimeout(timer);
      const cards=new Map();
      let waiting = false;
      const version = ++serial, next = [], list = document.createDocumentFragment();
      let ok = true;
      try {
        const snap = pending;
        if (!busy && snap && !snap.blocked && api.receipt) {
          // A timeout or an unknown receipt never releases the original id.
          const hash = await sha(JSON.stringify(snap.packet));
          const ack = await api.receipt(snap.packet).catch(() => null);
          if (!closed && version === serial && !busy && pending === snap && allowed(ack) &&
              ack.offline === profile.offline && ack.scope === scope && ack.request_id === snap.packet.request_id &&
              ack.sha256 === hash) {
            if (ack.status === 'expired' && ack.job_id === null) expire();
            else if (!profile.offline && ack.status === 'submitted') waiting = true;
            else if (!profile.offline && ['queued','rejected'].includes(ack.status)) settle(snap, ack);
          }
        }
        if (closed || version !== serial) return;
        more.hidden=true;
        const response = await api.history();
        for(let i=1;i<pages&&response.next;i++){
          const chunk=await api.history(response.next);
          require(chunk.scope===scope && chunk.accountScope===profile.accountScope);
          response.groups.push(...chunk.groups);
          response.next=chunk.next;
        }
        if(closed||version!==serial)return;
        more.hidden=!response.next;
        require(allowed(response) && response.offline === profile.offline && response.scope === scope);
        for (const [pos, group] of response.groups.entries()) {
          if (closed || version !== serial) return revoke(next);
          require(/^[0-9a-f]{32}$/.test(group.request_id) && group.rows.length > 0 && group.rows.length <= 20);
          const block = el('section', 'batch');
          const n = group.rows.length, unit = n === 1 ? 'ссылка' : n < 5 ? 'ссылки' : 'ссылок';
          block.append(el('h3', 'batch-title', 'Заявка ' + (response.groups.length-pos) + ' · ' + n + ' ' + unit));
          for (const [i, row] of group.rows.entries()) {
            if (closed || version !== serial) return revoke(next);
            require(i === row.index && typeof row.url === 'string');
            if(row.status==='editorial_member'){
              require(Number.isInteger(row.parent) && row.parent>=0 && row.parent<i &&
                group.rows[row.parent].status==='editorial_confirmed' && !row.draft);
              continue;
            }
            if (row.status === 'submitted' || row.status === 'waiting') waiting = true;
            const item = el('article', 'item'), title = el('div', 'row');
            const label = row.status === 'duplicate' ? 'Повтор строки ' + (row.duplicate_of + 1) :
              reasons[row.reason] || labels[row.status] || 'Статус неизвестен';
            const badge = el('strong', 'badge', label);
            title.append(el('span', 'number', String(i+1)), el('span', 'url', row.status==='editorial_confirmed'?'':row.url), badge);
            item.append(title);
            if(row.status==='editorial_confirmed'){
              badge.textContent='Загрузится при просмотре';
              cards.set(item,{id:group.request_id,row,rows:group.rows,badge});
            }
            if (row.draft && ['partial', 'unavailable'].includes(row.status)) {
              try { item.append(await readPreview(profile, group.request_id, row, next)); }
              catch { badge.textContent = 'Данные не прошли проверку'; }
            }
            if (row.status === 'fixture_confirmed' || row.status === 'private_confirmed') {
              if (row.status === 'fixture_confirmed') require(profile.offline === true);
              try {
                item.append(await readCard(profile, group.request_id, row, next));
                badge.classList.add('fs-ok');
              } catch { badge.textContent = 'Карточка не прошла проверку'; }
            }
            block.append(item);
          }
          list.append(block);
        }
        if (!response.groups.length) list.append(el('p', 'empty', 'Здесь появятся ваши подборки.'));
      } catch {
        ok = false;
        revoke(next);
        next.length = 0;
        list.replaceChildren(el('p', 'empty', 'История недоступна. Обновите список.'));
      }
      if (closed || version !== serial) return revoke(next);
      revoke(blobs);
      blobs = next;
      history.replaceChildren(list);
      observe(ok ? cards : new Map(),version);
      if (ok && waiting && !profile.offline && polls++ < 720 && !document.hidden)
        timer = setTimeout(poll, 5000);
      function poll(){
        if(closed)return;
        if(history.querySelector('[data-editing]'))timer=setTimeout(poll,5000);
        else void refresh();
      }
      return ok;
    }
    send.onclick = async () => {
      if (busy || closed || send.disabled) return;
      if (!pending) pending = {lines:lines.slice(), packet:packet(crypto.randomUUID().replaceAll('-', ''))};
      if (!save()) { update(); return; }
      busy = true;
      polls = 0;
      update();
      const snap = pending, sent = snap.packet;
      try {
        const hash = await sha(JSON.stringify(sent));
        if (closed) return;
        const ack = await api.send(sent);
        if (closed) return;
        require(allowed(ack) && ack.offline === profile.offline && ack.scope === scope && ack.request_id === sent.request_id && ack.sha256 === hash);
        if (ack.status === 'submitted' && !profile.offline) {
          note.textContent = 'Заявка отправлена. Ждём подтверждения приёма.';
        } else settle(snap, ack);
        busy = false;
        void refresh();
      } catch (e) {
        if (closed) return;
        if (e?.message === 'select_finance_unknown') {
          note.textContent = 'Отправка остановлена до проверки расходов.';
          pending.blocked = true;
          if (!closed) save();
        } else note.textContent = 'Приём не подтверждён. Повтор отправит тот же снимок.';
      } finally { busy = false; update(); }
    };
    if (pending?.blocked) note.textContent = 'Отправка остановлена до проверки расходов.';
    else if (pending) note.textContent = 'Приём не подтверждён. Повтор отправит тот же снимок.';
    reload.onclick = refresh;
    const expireSession=()=>{
      if(closed)return;
      if(profile.until*1000>Date.now()){
        expiry=setTimeout(expireSession,Math.min(2147483647,profile.until*1000-Date.now()));
        return;
      }
      closed=true;
      observer?.disconnect();
      clearTimeout(timer);
      clearTimeout(expiryTimer);
      revoke(blobs);
      root.replaceChildren(el('p','empty','Срок доступа истёк.'));
    };
    let expiry;
    if(profile.accountScope && !(profile.permanent===true && profile.until===null))expireSession();
    update();
    void refresh();
    return {refresh, close(wipe = false) {
      clearTimeout(expiry);
      closed = true;
      observer?.disconnect();
      clearTimeout(expiryTimer);
      clearTimeout(timer);
      revoke(blobs);
      root.replaceChildren();
      if (wipe) { try { sessionStorage.removeItem(key); } catch {} }
    }};
  }
  window.FashionSelect = Object.freeze({allowed, mount});
})();
