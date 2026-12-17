import {visibleCaption} from './core.ts';

export const escape = value => String(value).replace(/[&<>"']/g, c =>
  ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

export function money(value, currency='RUB'){
  const [whole,cents]=(Math.round(value*100)/100).toFixed(2).split('.');
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g,' ')+(cents==='00'?'':','+cents)+
    (currency==='RUB'?' ₽':' '+currency);
}

// Only validated items enter this formatter. Each anchor stays indivisible when splitting text.
export function productLines(items){
  const codes=new Set();
  let total=0, complete=true;
  const lines=items.map(({url,name,shop,price,currency='RUB'})=>{
    const cents=Math.round(Number(price)*100);
    const priced=Number.isSafeInteger(cents) && cents>0 && cents/100===Number(price) && /^[A-Z]{3}$/.test(currency);
    complete &&= priced;
    codes.add(currency);
    if(priced)total+=cents;
    return '• <a href="'+escape(url)+'">'+escape(name)+'</a> — '+escape(shop)+
      (priced?' — '+money(cents/100,currency):'');
  });
  if(complete && codes.size===1 && Number.isSafeInteger(total))lines.push('','<b>Итого: '+money(total/100,[...codes][0])+'</b>');
  return lines;
}

export function productText(title,body,items){
  return ['<b>'+escape(title)+'</b>','',escape(body),'',...productLines(items)].join('\n');
}

export function productParts(text,frames){
  const parts=[];
  for(let i=0;i<frames.length;i+=10){
    const group=frames.slice(i,i+10);
    parts.push({kind:group.length===1?'photo':'album',text:'',frames:group,html:true});
  }
  if(parts.length===1 && visibleCaption(text).length<=1024){
    parts[0].text=text;
    return parts;
  }
  let pending='';
  function flush(){
    if(pending.trim())parts.push({kind:'text',text:pending.trim(),frames:[],html:true});
    pending='';
  }
  for(const line of text.split('\n')){
    if(visibleCaption(pending+line).length>4096)flush();
    if(visibleCaption(line).length>4096){
      if(line.includes('<'))throw Error('product_line_too_long');
      let length=0;
      for(const char of visibleCaption(line)){
        if(length+char.length>4096){flush();length=0;}
        pending+=escape(char);
        length+=char.length;
      }
    }else pending+=line;
    pending+='\n';
  }
  flush();
  if(!parts.length || parts.length>64)throw Error('invalid_publication_size');
  return parts;
}

// Both private Moda and Select attach verified local JPEGs, never remote image URLs.
export function attachPhotos(form,photos,caption,html=false){
  if(photos.length<1 || photos.length>10)throw Error('photo_count');
  const first=caption ? {caption,...(html?{parse_mode:'HTML'}:{})} : {};
  const blob=photo=>new Blob([photo.bytes],{type:'image/jpeg'});
  if(photos.length===1){
    for(const [key,value] of Object.entries(first))form.set(key,value);
    form.set('photo',blob(photos[0]),photos[0].name);
    return 'sendPhoto';
  }
  form.set('media',JSON.stringify(photos.map((photo,i)=>({
    type:'photo',media:'attach://'+photo.name,...(i===0?first:{})
  }))));
  for(const photo of photos)form.set(photo.name,blob(photo),photo.name);
  return 'sendMediaGroup';
}
