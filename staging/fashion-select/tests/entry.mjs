// Local Auth and RPC transport only. Invoke the application's registered Deno handler.
export async function start(query,json,run){
  const need=ok=>{if(!ok)throw Error('refused');};
  const host='x'.repeat(20)+'.supabase.co', origin='https://'+host;
  const expires=Math.floor(Date.now()/1000)+3600;
  const claims={sub:'alice',role:'select_p',iss:origin+'/auth/v1',select_node:'node',exp:expires};
  const token='eyJtest.'+Buffer.from(JSON.stringify(claims)).toString('base64url')+'.'+run;
  const publishable='sb_publishable_'+'x'.repeat(24);
  const config={enabled:true,version:2,subject:'alice',node:'node',namespace:'select-pilot',
    host,expires,publishable,token};
  const env={SUPABASE_URL:origin,MYSPACE_SELECT_V2:JSON.stringify(config)};
  let handler;
  globalThis.Deno={serve:fn=>{handler=fn;},env:{get:k=>{need(Object.hasOwn(env,k));return env[k];}}};
  const dispatch=(r,q)=>{
    need(/^[prwo]$/.test(r));
    return query(r+'_alice','select select_'+r+'_v2('+json(q)+')::text');
  };
  globalThis.fetch=async (url,options)=>{
    need(options.headers.apikey===publishable&&options.redirect==='error');
    const auth=options.headers.Authorization;
    if(url===origin+'/auth/v1/user'&&options.method==='GET'){
      const match=/^Bearer eyJtest\.(alice|bob|other)\.synthetic$/.exec(auth);
      need(match);
      return Response.json({id:match[1],is_anonymous:false,app_metadata:{select_channel:'v2'}});
    }
    need(url===origin+'/rest/v1/rpc/select_p_v2'&&options.method==='POST'&&auth==='Bearer '+token);
    return Response.json(await dispatch('p',JSON.parse(options.body).q));
  };
  await import('../../../supabase/functions/myspace-pwa/index.ts');
  need(typeof handler==='function');
  return {handler,operation(path,authorization,q){
    const role=/^\/rest\/v1\/rpc\/select_([rwo])_v2$/.exec(path)?.[1];
    const parts=authorization.split('.');
    need(role&&parts.length===3&&parts[0]==='Bearer eyJtest'&&parts[2]===run);
    const c=JSON.parse(Buffer.from(parts[1],'base64url'));
    need(c.role==='select_'+role&&c.sub===claims.sub&&c.select_node===claims.select_node&&c.iss===claims.iss);
    return dispatch(role,q);
  }};
}
