// Auth facts use the current user for both Auth and RPC. No server key is used in this mode.
// The role issuer and Data API must independently verify the signed capability and membership.
const sha = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),
  b=>b.toString(16).padStart(2,'0')).join('');
const need = ok => {if(!ok) throw Error('select_access');};
const id = value => typeof value==='string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(value);

export function selectVerifier(request, env, owner) {
  if(request.method!=='POST'||!/^Bearer eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(request.headers.get('authorization')||''))return null;
  try {
    const raw=env.get('MYSPACE_SELECT_V2');
    if(!raw||raw.length>16384)return null;
    const config=JSON.parse(raw);
    if(config?.enabled!==true || config.version!==2)return null;
    const {subject:fixed,node,expires,namespace,publishable,token}=config;
    const origin=env.get('SUPABASE_URL');
    const offline=namespace==='select-pilot';
    const shared=config.access==='auth_space';
    const facts=shared||config.access==='auth_facts';
    need(config.access===undefined||(facts&&!offline&&token===undefined&&fixed!==node));
    need((namespace==='select-private'||(offline&&new URL(request.url).hostname==='127.0.0.1')) &&
      /^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(origin) && config.host===new URL(origin).hostname &&
      typeof publishable==='string' && /^sb_publishable_[a-zA-Z0-9_-]{20,128}$/.test(publishable) && id(node) && (shared ? fixed===undefined : id(fixed)) &&
      Number.isSafeInteger(expires) && expires*1000>Date.now());
    if(!facts){
      need(typeof token==='string' &&
        token.length<=8192 && /^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(token));
      // Structural rejection only. A decoded JWT never authenticates a person or SQL role.
      const claims=JSON.parse(atob(token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));
      need(claims.role==='select_p' && claims.iss===origin+'/auth/v1' && claims.sub===fixed &&
        claims.select_node===node && Number.isSafeInteger(claims.exp) && claims.exp>=expires);
    }

    async function read(path,bearer,body){
      need(Date.now()<expires*1000);
      const response=await fetch(origin+path,{
        method:body?'POST':'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(5000),
        headers:{apikey:publishable,Authorization:'Bearer '+bearer,'Content-Type':'application/json'},
        ...(body?{body:JSON.stringify(body)}:{})
      });
      need(response.status===200 && response.body);
      const limit=body?4194304:65536;
      const reader=response.body.getReader(), decoder=new TextDecoder('utf-8',{fatal:true});
      let size=0, text='';
      try{
        for(;;){
          const {value,done}=await reader.read();
          if(done)break;
          size+=value.length;
          need(size<=limit && Date.now()<expires*1000);
          text+=decoder.decode(value,{stream:true});
        }
      }finally{await reader.cancel();}
      return JSON.parse(text+decoder.decode());
    }
    return async userToken=>{
      need(userToken.length<=12288 && userToken!==token);
      const user=await read('/auth/v1/user',userToken);
      const subject=shared?'myspace':fixed;
      need(user.is_anonymous===false && (shared ?
        id(owner)&&user.id===owner&&owner!==node&&user.app_metadata?.select_node==null :
        user.id===fixed&&user.app_metadata?.select_channel==='v2'));
      async function operation(op,data={}){
        const q={uid:subject,node,namespace,op,...data};
        if(facts)q.side='p';
        const reply=await read(facts?'/rest/v1/rpc/select_facts_v2':'/rest/v1/rpc/select_p_v2',
          facts?userToken:token,{q});
        need(reply.uid===subject && reply.node===node && reply.namespace===namespace && reply.op===op);
        return reply.value;
      }
      need(await operation('subject')===subject);
      return {subject,offline,expires:expires*1000,access:'select:own',
        put:async(id,bytes)=>operation('put',{id,body:new TextDecoder('utf-8',{fatal:true}).decode(bytes),sha256:await sha(bytes)}),
        receipt:(id,sha256)=>operation('receipt',{id,sha256}),
        read:()=>operation('history'),
        authorizeDraft:({id,index,receipt,manifest})=>operation('authorize',{id,index,receipt,url:manifest.url})};
    };
  } catch {return null;}
}
