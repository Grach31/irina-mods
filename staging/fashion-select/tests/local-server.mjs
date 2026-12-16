// Opt-in local pilot. No production verifier, hosted URL or project credentials.
import {spawn,execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {createInterface} from 'node:readline';
import {selectRequest, V2_BYTES} from '../../../supabase/functions/myspace-pwa/select.mjs';

const docker=['--host','npipe:////./pipe/docker_engine'];
const [container] = process.argv.slice(2);
const need = ok => { if (!ok) throw Error('refused'); };
need(process.version==='v26.13.0' && /^[a-f0-9]{64}$/.test(container));
const hash = data => createHash('sha256').update(data).digest('hex');
const digest = value => hash(JSON.stringify(value, (k,v) =>
  v && v.constructor===Object ? Object.fromEntries(Object.keys(v).sort().map(key=>[key,v[key]])) : v));
const scope = uid => digest(['select-profile',uid]);
const pathOf = (uid,id) => 'select-input/'+uid+'/'+id+'.json';
const bytes = b => "decode('"+Buffer.from(b).toString('hex')+"','hex')";
const text = s => "convert_from("+bytes(s)+",'UTF8')";
const json = obj => text(JSON.stringify(obj))+'::jsonb';

// Separate local socket logins, no privileged database connection in the HTTP adapter.
// One JSON value per query. Never interpolate caller text as SQL or a role.
const sessions = new Map();
function query(role, sql) {
  need(/^[prwo]_(alice|bob)$/.test(role));
  if(!sessions.has(role)){
    const db=spawn('docker',[...docker,'exec','-i','--user','postgres','-e','PGOPTIONS=-c statement_timeout=5000',
      container,'psql','-XqAt','-P','null=null','-v','ON_ERROR_STOP=1','-h','/tmp','-U',role,'postgres'],
      {windowsHide:true,stdio:['pipe','pipe','ignore']});
    const queue=[];
    const fail=()=>{
      sessions.delete(role);
      for(const call of queue.splice(0))call.reject(Error('database'));
    };
    db.on('exit',fail);
    db.on('error',fail);
    db.stdin.on('error',fail);
    createInterface({input:db.stdout}).on('line',line=>{
      const task=queue.shift();
      if(!task)return;
      try{task.resolve(JSON.parse(line));}catch{task.reject(Error('response'));}
    });
    sessions.set(role,{db,queue});
  }
  const {db,queue}=sessions.get(role);
  return new Promise((resolve,reject)=>{
    queue.push({resolve,reject});
    db.stdin.write(sql.replaceAll('\n',' ')+';\n');
  });
}
async function grant(uid){
  need(uid==='alice'||uid==='bob');
  const sql=s=>query('p_'+uid,s);
  need(await sql('select active()::text'));
  async function receipt(id,sha256){
    const row=await sql(`select (select json_build_object('ack',ack,'expired',tick()>=expires)
      from packets where id=${text(id)} and fingerprint=${text(sha256)})`);
    need(row);
    return {scope:scope(uid),sha256,request_id:id,status:row.ack?.status||(row.expired?'expired':'submitted'),
      job_id:row.ack?.job_id};
  }
  return {subject:uid,offline:true,access:'select:own',expires:Date.now()+60000,receipt,
    async authorizeDraft({id,index,subject,receipt:r,manifest:m}){
      // Synthetic server role only. Database time and the filtered packet are authoritative.
      if(subject!==uid||!r.offline||!m.offline||!Number.isSafeInteger(index))return false;
      return sql(`select exists(select from packets where id=${text(id)} and active()
        and fingerprint=${text(r.request_sha256)} and issued<=tick() and tick()<${r.expires}
        and convert_from(body,'UTF8')::jsonb->'urls'->>${index}=${text(m.url)}
        and visible_result->'rows'->${index}->'draft'->'receipt'=${json(r)})::text`);
    },
    async put(id,body){
      await sql(`with created as (insert into packets(id,body) values(${text(id)},${bytes(body)})
        on conflict do nothing returning id) select count(*) from created`);
      return receipt(id,hash(body));
    },
    async read(){
      const groups=await sql(`select coalesce(jsonb_agg(coalesce(visible_result,jsonb_build_object('request_id',id,
          'rows',(select jsonb_agg(jsonb_build_object('index',i-1,'url',url,'status',
            case when ack->>'status'='rejected' then 'rejected'
                 when tick()>=expires then case when ack is null then 'expired' else 'expired_after_ack' end
                 when ack is null then 'submitted' else 'waiting' end) order by i)
          from jsonb_array_elements_text(convert_from(body,'UTF8')::jsonb->'urls') with ordinality u(url,i))))
        order by issued desc,id),'[]') from packets`);
      return {scope:scope(uid),offline:true,groups:groups.map(g=>({...g,scope:scope(uid)}))};
    }};
}

async function bridge(role,uid,q){
  const sql=s=>query(role+'_'+uid,s);
  const {op,path,receipt,projection,sha256}=q;
  need(await sql('select active()::text'));
  if(role==='r'){
    if(op==='subject')return uid;
    if(op==='list'){
      need(q.pending===true&&q.limit===4);
      const ids=await sql(`with page as (
        select id,ticket from packets where not finished and offers<3 and ticket is not null and expires>tick() and issued<=tick()
        order by ticket limit 4 for update skip locked
      ), moved as (
        update packets p set ticket=nextval('turn'),offers=offers+1 from page
        where p.id=page.id returning p.id,page.ticket
      ) select coalesce(jsonb_agg(id order by ticket),'[]') from moved`);
      return ids.map(id=>pathOf(uid,id));
    }
  }
  const id=path?.split('/').at(-1)?.slice(0,32);
  need(/^[a-f0-9]{32}$/.test(id)&&path===pathOf(uid,id));
  if(role==='r'&&op==='read'){
    const record=await sql(`select (select json_build_object('subject',uid,'node','node','issued',issued,
      'expires',expires,'body',convert_from(body,'UTF8'),'sha256',fingerprint) from packets where id=${text(id)})`);
    need(record);
    return record;
  }
  need(role==='w');
  if(op==='ack'){
    const {input_path,...ack}=receipt;
    need(input_path===path&&ack.request_id===id&&ack.offline===true&&
      (ack.status==='queued'?/^[0-9a-f]{64}$/.test(ack.job_id):ack.status==='rejected'&&ack.job_id===null));
    need(await sql(`with applied as (update packets set ack=${json(ack)},offers=0
      where id=${text(id)} and fingerprint=${text(ack.sha256)} and (ack is null or ack=${json(ack)})
      returning id) select (count(*)=1)::text from applied`));
    return ack;
  }
  need(op==='result'&&projection.scope===scope(uid)&&projection.offline===true&&projection.groups.length===1);
  const [group]=projection.groups;
  need(group.request_id===id&&Array.isArray(group.rows));
  const ok=await sql(`with applied as (update packets set result=${json(group)}
    where id=${text(id)} and fingerprint=${text(sha256)} and ack is not null returning id)
    select (count(*)=1)::text from applied`);
  need(ok);
  return digest([path,sha256,projection]);
}

async function object(uid,q){
  const {op,id,folder,name,index,mode}=q;
  need(['select_moda','select_fashion_daily'].includes(mode)&&Number.isInteger(index)&&index>=0&&index<20);
  const card=digest([digest(['my_space/fashion_select',pathOf(uid,id),mode]),index]);
  const observed=folder==='select-pilot/'+digest(uid)+'/'+card;
  need(observed||folder==='select-fixture/'+digest(uid)+'/'+card);
  const sql=s=>query('o_'+uid,s);
  need(await sql('select active()::text'));
  const prefix=folder+'/';
  if(op==='list'){
    need(q.offset===0);
    return sql(`select coalesce(jsonb_agg(json_build_object('name',split_part(name,'/',4)) order by name),'[]')
      from objects where id=${text(id)} and starts_with(name,${text(prefix)})`);
  }
  need(/^(manifest\.json|[a-f0-9]{64}\.jpg)$/.test(name));
  const key=text(prefix+name);
  if(op==='get'){
    return sql(`select coalesce(to_json((select encode(bytes,'hex') from objects where id=${text(id)} and name=${key})),'null')`);
  }
  need(op==='put');
  const body=Buffer.from(q.hex,'hex');
  need(body.length&&body.toString('hex')===q.hex);
  if(name==='manifest.json'){
    const m=JSON.parse(body);
    if(observed)need(m.version==='select_private_v1'&&m.recipient===scope(uid)&&m.destination==='select-pilot/'+digest(uid));
    need(m.card_id===card&&m.offline===true&&m.publication_status==='unpublished'&&
      m.storage_allowed===false&&m.publication_allowed===false);
  }else need(name===hash(body)+'.jpg');
  need(await sql(`with created as (insert into objects(id,name,bytes) values(${text(id)},${key},${bytes(body)})
    on conflict do nothing returning name) select (count(*)=1)::text from created`));
  return true;
}

const input=createInterface({input:process.stdin});
const {value:run}=await input[Symbol.asyncIterator]().next();
need(/^[a-f0-9]{32}$/.test(run));
const proof=execFileSync('docker',[...docker,'inspect','--format',
  '{{.Image}} {{.HostConfig.NetworkMode}} {{len .Mounts}} {{index .Config.Labels "select.test"}}',container],
  {windowsHide:true,encoding:'utf8'}).trim();
need(proof==='sha256:1fe65f6411963e7aee04b9bbf4dbec784879cf179e447ca54b040454bb01e6a7 none 0 '+run);
const entry=process.argv[3]==='entry'?await (await import('./entry.mjs')).start(query,json,run):null;
const server=createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Content-Type','application/json');
  try{
    need(req.method==='POST'&&req.headers['x-test-run']===run);
    const pwa=req.url.startsWith('/myspace-pwa?select=');
    const limit=pwa?V2_BYTES:4*1024*1024;
    const chunks=[];
    let size=0;
    for await(const chunk of req){size+=chunk.length;need(size<=limit);chunks.push(chunk);}
    const body=Buffer.concat(chunks);
    if(pwa){
      const request=new Request('http://127.0.0.1'+req.url,{method:'POST',
        headers:{authorization:req.headers.authorization||''},body});
      const answer=entry?await entry.handler(request):await selectRequest(request,{},grant);
      res.writeHead(answer.status);
      res.end(await answer.text());
      return;
    }
    if(entry){
      const answer=await entry.operation(req.url,req.headers.authorization,JSON.parse(body).q);
      res.end(JSON.stringify(answer));
      return;
    }
    const match=/^Bearer node\/([rwo])\/(alice|bob)$/.exec(req.headers.authorization||'');
    need(match&&req.url==='/node/'+match[1]);
    const [,role,uid]=match;
    const q=JSON.parse(body);
    need(q.uid===uid);
    res.end(JSON.stringify(role==='o'?await object(uid,q):await bridge(role,uid,q)));
  }catch{res.writeHead(403);res.end('{}');}
});
server.listen(0,'127.0.0.1',()=>console.log(server.address().port));
input.on('close',()=>server.close(()=>{
  for(const {db} of sessions.values())db.stdin.end();
}));
