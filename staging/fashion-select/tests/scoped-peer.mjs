// No remote host. Substitute only the server grant and immutable mailbox.
import {createHash} from 'node:crypto';
import {createInterface} from 'node:readline';
import {selectRequest} from '../../../supabase/functions/myspace-pwa/select.mjs';
const hash = data => createHash('sha256').update(data).digest('hex');
const digest = value => hash(JSON.stringify(value, (k,v) =>
  v && v.constructor===Object ? Object.fromEntries(Object.keys(v).sort().map(key=>[key,v[key]])) : v));
const users = new Set(['alice','bob']), box = new Map();
const scope = uid => digest(['select-profile',uid]);
const pathOf = (uid,id) => 'select-input/'+uid+'/'+id+'.json';
function need(ok){if(!ok)throw Error('refused')}
// A bounded eligibility index over the same immutable inputs, not a second job queue.
// now is supplied only by the isolated server clock, never by the browser packet.
const outstanding = new Map([...users].map(uid=>[uid,new Set()]));
function page(uid,now,limit){
  need(users.has(uid)&&Number.isSafeInteger(now)&&Number.isInteger(limit)&&limit>0&&limit<=4);
  const paths=outstanding.get(uid), out=[];
  const size=Math.min(limit,paths.size);
  for(let i=0;i<size;i++){
    const path=paths.values().next().value, entry=box.get(path);
    paths.delete(path);
    if(entry.result||entry.expires<=now||entry.offers>=3)continue;
    paths.add(path);
    entry.offers++;
    out.push(path);
  }
  return out;
}
function grant(uid,now){
  need(users.has(uid));
  return {subject:uid, offline:true, access:'select:own', expires:Date.now()+60000,
    put(id,bytes){
      const path=pathOf(uid,id),sha256=hash(bytes);
      need(Number.isSafeInteger(now));
      if(!box.has(path)){
        box.set(path,{uid,sha256,bytes,request_id:id,issued:now,expires:now+300,offers:0});
        outstanding.get(uid).add(path);
      }
      return this.receipt(id,sha256);
    },
    receipt(id,sha256){
      const entry=box.get(pathOf(uid,id));
      need(users.has(uid)&&entry?.sha256===sha256);
      return {scope:scope(uid),sha256,request_id:id,status:entry.ack?.status||(now>=entry.expires?'expired':'submitted'),job_id:entry.ack?.job_id};
    },
    read(){
      return {scope:scope(uid),offline:true,groups:[...box.values()].filter(e=>e.uid===uid&&e.result)
        .map(e=>({...e.result,scope:scope(uid)}))};
    }};
}
let lost=true;
export async function dispatch({op,path,uid,now,body,receipt,action,auth,projection,sha256,pending,limit}){
  if(op==='request'){
    const request=new Request('https://local.invalid/?select='+action,{method:'POST',
      headers:{authorization:auth},body:body||undefined});
    const response=await selectRequest(request,{},token=>grant(token,now));
    return {status:response.status,data:await response.json()};
  }
  if(op==='revoke')return users.delete(uid);
  if(op==='list'&&pending===true)return page(uid,now,limit);
  if(op==='list'){
    need(pending===undefined&&uid===undefined&&limit===undefined);
    return [...box.entries()].filter(([,e])=>users.has(e.uid)).map(([p])=>p);
  }
  if(op==='count')return box.size;
  if(op==='loss')return !lost;
  if(op==='subject')return grant(uid).subject;
  const entry=box.get(path);
  need(entry&&users.has(entry.uid));
  if(op==='read')return {subject:entry.uid,node:'node',issued:entry.issued,expires:entry.expires,
    body:new TextDecoder().decode(entry.bytes),sha256:entry.sha256};
  need(entry.uid===uid&&entry.issued<=now&&now<entry.expires);
  if(op==='ack'){
    need(receipt.input_path===path&&receipt.sha256===entry.sha256&&receipt.request_id===entry.request_id);
    const {input_path,...out}=receipt;
    need(!entry.ack||digest(entry.ack)===digest(out));
    // A verified, committed admission proves the reader is healthy. It need not
    // finish the job in three polls. Only consecutive unacknowledged offers count.
    entry.ack=out;
    entry.offers=0;
    if(lost){lost=false;throw Error('lost')}
    return out;
  }
  need(op==='result'&&entry.ack&&entry.sha256===sha256&&projection.scope===scope(uid)&&projection.offline===true);
  const [group]=projection.groups;
  need(projection.groups.length===1&&group.request_id===entry.request_id);
  need(!entry.result||digest(entry.result)===digest(group));
  entry.result=group;
  outstanding.get(uid).delete(path);
  return digest([path,sha256,projection]);
}
if(import.meta.main)for await (const line of createInterface({input:process.stdin})) {
  try { console.log(JSON.stringify({value:await dispatch(JSON.parse(line))})); }
  catch {console.log(JSON.stringify({error:'deferred'}))}
}
