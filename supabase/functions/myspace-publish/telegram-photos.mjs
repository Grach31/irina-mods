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
