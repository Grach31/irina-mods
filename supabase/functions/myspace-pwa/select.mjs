import {permanentAccount,currentCard} from './select-access.mjs';
const encoder = new TextEncoder();
const check = (ok, code) => { if (!ok) throw new Error(code); };
const text = value => typeof value === 'string' && !/[\uD800-\uDFFF]/u.test(value);
// The v2 sender cannot choose a parser, owner, node, clock or private object path.
export const V2_BYTES = 20 * 2048 * 4 + 1024 * 6 + 256;
export function encodeRequest(packet) {
  check(packet && Object.getPrototypeOf(packet) === Object.prototype &&
    Object.keys(packet).every(k => ['version','request_id','urls','wishes'].includes(k)), 'select_fields');
  const {version, request_id, urls, wishes} = packet;
  check(version === 2 && typeof request_id === 'string' && /^[a-f0-9]{32}$/.test(request_id), 'select_id');
  check(Array.isArray(urls) && urls.length >= 1 && urls.length <= 20 && Array.from(urls).every(text), 'select_urls');
  const snapshot = {version, request_id, urls};
  if (Object.hasOwn(packet, 'wishes')) {
    check(text(wishes) && encoder.encode(wishes).length <= 1024, 'select_wishes');
    snapshot.wishes = wishes;
  }
  const body = JSON.stringify(snapshot);
  check(encoder.encode(body).length <= V2_BYTES, 'select_packet_size');
  return body;
}

// Web-standard request adapter on the existing PWA entry point. No project client or owner fallback.
// verify must validate the current bearer and return only sender-scoped operations.
// put must atomically bind bytes, node, server time and TTL under (subject, request_id).
// read must return only the same subject's verified projection. Both must recheck the grant.
const sha = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
  n => n.toString(16).padStart(2, '0')).join('');

async function snapshot(request) {
  check(request.body && Number(request.headers.get('content-length')) <= V2_BYTES, 'size');
  const reader = request.body.getReader(), buffer = new Uint8Array(V2_BYTES);
  let length = 0;
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      check(length + value.length <= V2_BYTES, 'size');
      buffer.set(value, length);
      length += value.length;
    }
  } finally { await reader.cancel(); }
  const bytes = buffer.slice(0, length);
  const raw = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(bytes);
  const packet = JSON.parse(raw);
  check(encodeRequest(packet) === raw, 'canonical');
  return {bytes, id:packet.request_id, hash:await sha(bytes)};
}

// The session verifier owns the read decision. It must recheck the immutable request,
// sealed receipt, current per-frame rights, recipient, time and revocations on each read.
async function privateRow(grant, scope, id, row, index) {
  const {subject, offline} = grant;
  const hash = value => sha(encoder.encode(value));
  if (row.draft?.receipt?.version === 'select_link_facts_v1') {
    const {body, binding, receipt:r, jpeg} = row.draft;
    check(typeof grant.authorizeDraft === 'function' && /^[0-9a-f]{32}$/.test(id) &&
      ['partial','unavailable'].includes(row.status) && index === row.index && jpeg === null &&
      typeof body === 'string' && await hash(body) === r.sha256 && r.recipient === scope &&
      r.offline === offline && binding === await hash(JSON.stringify([scope,id,index,r.sha256])), 'receipt');
    const m = JSON.parse(body);
    check(m.version === r.version && m.offline === offline && m.recipient === scope && m.index === index &&
      m.status === row.status && m.reason === row.reason && m.accepted === false && !m.photo && !m.photos &&
      !m.files && m.publication_allowed === false && m.storage_allowed === false &&
      m.destination === (offline ? 'select-pilot/' : 'select-private/') + await hash(JSON.stringify(subject)) &&
      m.request_sha256 === r.request_sha256 && /^[a-f0-9]{64}$/.test(r.request_sha256) &&
      m.url === row.url && m.facts.url === row.url && m.evidence.by_link === true &&
      Number.isSafeInteger(m.observed) && Number.isSafeInteger(r.expires) &&
      m.observed < m.expires && m.expires === r.expires, 'manifest');
    if (await grant.authorizeDraft({id,index,subject,receipt:r,manifest:m}) !== true ||
        (!offline && Date.now() >= r.expires * 1000))
      return {index,url:row.url,status:'rejected',reason:'read_denied'};
    return {index,url:row.url,status:row.status,reason:row.reason,draft:{body,binding,receipt:r,jpeg}};
  }
  if (row.status !== 'private_confirmed') {
    check(offline || (!row.draft && row.status !== 'fixture_confirmed'), 'binding');
    return row;
  }
  check(typeof grant.authorizeDraft === 'function', 'access');
  const {body, manifest, binding, receipt:r} = row.draft;
  check(/^[0-9a-f]{32}$/.test(id) && row.index === index &&
    r.version === 'select_private_receipt_v1' && r.offline === offline && r.recipient === scope &&
    typeof body === 'string' && typeof manifest === 'string' &&
    await hash(body) === r.sha256 && await hash(manifest) === r.manifest_sha256, 'receipt');
  const m = JSON.parse(manifest);
  const group = await hash(JSON.stringify(['my_space/fashion_select', 'select-input/'+subject+'/'+id+'.json','select_moda']));
  check(m.version === 'select_private_v1' && m.offline === offline && m.recipient === scope &&
    m.mode === 'private_fashion_select' && m.format === 'select_moda' && m.group_id === group &&
    m.card_id === r.card_id && m.card_id === await hash(JSON.stringify([group,index])) &&
    m.index === index && m.url === row.url && m.facts.url === row.url &&
    m.destination === (offline ? 'select-pilot/' : 'select-private/') + await hash(JSON.stringify(subject)) &&
    m.request_sha256 === r.request_sha256 && /^[a-f0-9]{64}$/.test(r.request_sha256) &&
    m.publication_status === 'unpublished' && m.publication_allowed === false && m.storage_allowed === !offline &&
    m.rights.private_copy === true && m.rights.private_display === true && m.rights.transfer === false &&
    m.rights.publish === false && m.photos.length >= 2 && m.photos.length <= 3 &&
    m.photos.every(p => p.owner === row.url && p.local_only === offline) &&
    m.expires === r.expires && Number.isSafeInteger(r.expires) &&
    Number.isSafeInteger(m.observed) && m.observed < m.expires &&
    JSON.stringify(m) === JSON.stringify(JSON.parse(body).manifest) &&
    binding === await hash(JSON.stringify([scope,id,index,r.card_id,r.sha256])), 'manifest');
  const decision = await grant.authorizeDraft({id,index,subject,receipt:r,manifest:m});
  if (decision !== true || (!offline && Date.now() >= r.expires * 1000))
    return {index, url:row.url, status:'rejected', reason:'media_denied'};
  return row;
}

async function command(request,limit,empty=false){
  check(request.body,'body');
  const buffer=new Uint8Array(limit), reader=request.body.getReader();
  let length=0;
  try{
    for(;;){
      const {value,done}=await reader.read();
      if(done)break;
      check(length+value.length<=limit,'size');
      buffer.set(value,length);
      length+=value.length;
    }
  }finally{await reader.cancel();}
  if(empty&&!length)return {};
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.slice(0,length)));
}

export async function selectRequest(request, headers, verify = null) {
  const h = {...headers, 'Cache-Control':'no-store', 'Access-Control-Allow-Headers':'authorization,content-type'};
  const response = (value, status=200) => Response.json(value, {status, headers:h});
  if (request.method === 'OPTIONS') return new Response(null, {status:204, headers:h});
  const action = new URL(request.url).search;
  if (!verify || request.method !== 'POST' || !['?select=profile','?select=submit','?select=receipt','?select=history','?select=card','?select=copy','?select=edit'].includes(action))
    return response({error:'select_disabled'}, 403);
  let authorized = false;
  try {
    const token = /^Bearer ([^\s]+)$/.exec(request.headers.get('authorization') || '')?.[1];
    check(token, 'access');
    const grant = await verify(token);
    const valid = g => g?.access === 'select:own' && typeof g.subject === 'string' &&
      /^[a-z0-9][a-z0-9_-]{0,63}$/.test(g.subject) && typeof g.offline === 'boolean' &&
      (permanentAccount(g) || (!g.permanent && Number.isSafeInteger(g.expires) && Date.now()<g.expires));
    check(valid(grant), 'access');
    authorized = true;
    const {subject,offline} = grant;
    const scope = await sha(encoder.encode(JSON.stringify(['select-profile', subject])));
    const profile = {scope, offline, channel:'select_v2'};
    if(grant.account){
      // Keep the installed shared draft key, including any packet awaiting its receipt.
      profile.accountScope=scope;
      profile.until=grant.until;
      if(permanentAccount(grant))Object.assign(profile,{permanent:true,previousEnd:grant.previousEnd});
      profile.canPublish=grant.owner===true;
    }
    let out = {};
    if(action==='?select=copy'||action==='?select=edit'){
      const edit=action==='?select=edit', cmd=await command(request,edit?26000:256);
      const {id,index,fingerprint,revision,title,body}=cmd;
      check(grant.account && !offline && typeof id==='string' && /^[a-f0-9]{32}$/.test(id) &&
        Number.isInteger(index)&&index>=0&&index<20&&typeof fingerprint==='string'&&/^[a-f0-9]{64}$/.test(fingerprint) &&
        Object.keys(cmd).every(k=>['id','index','fingerprint'].includes(k)||
          edit&&['revision','title','body'].includes(k)),'address');
      if(edit)check(Number.isSafeInteger(revision)&&revision>=0&&text(title)&&text(body)&&title.trim()&&
          title.length<=200&&body.trim()&&body.length<=6000,'copy');
      const saved=await (edit?grant.edit(cmd):grant.copy(cmd));
      check(Number.isSafeInteger(saved.revision)&&saved.revision>=0&&(!edit||saved.revision===revision+1),'revision');
      out.copy=saved;
    }
    if (action === '?select=submit' || action === '?select=receipt') {
      const {id,bytes,hash} = await snapshot(request);
      check(valid(grant), 'access');
      const ack = action === '?select=submit' ? await grant.put(id, bytes) : await grant.receipt(id, hash);
      check(ack?.scope === scope && ack.request_id === id && ack.sha256 === hash &&
        ['submitted','queued','rejected','expired'].includes(ack.status) && (ack.status === 'queued' ?
          /^[a-f0-9]{64}$/.test(ack.job_id) : ack.job_id == null), 'binding');
      out = {request_id:id, sha256:hash, status:ack.status, job_id:ack.job_id ?? null};
    }
    if (action === '?select=card') {
      check(subject==='myspace' && !offline && grant.card && request.body,'access');
      const {id,index,fingerprint}=await command(request,256);
      check(typeof id==='string' && /^[a-f0-9]{32}$/.test(id) && Number.isInteger(index) && index>=0 &&
        index<20 && typeof fingerprint==='string' && /^[a-f0-9]{64}$/.test(fingerprint),'address');
      const body=await grant.card(id,index,fingerprint);
      check(typeof body==='string' && await sha(encoder.encode(body))===fingerprint,'fingerprint');
      const m=JSON.parse(body);
      const piece=m.version==='select_piece_v4', group=m.version==='select_group_v4';
      check((piece || group || m.version==='select_card_v3') && m.request_id===id && m.index===index && m.recipient===scope &&
        m.publication_allowed===false && m.url===m.facts.url && ['news','product'].includes(m.facts.kind) &&
        currentCard(grant,m) &&
        m.photos.length<=3 && m.photos.every(p=>p.owner===m.url),'card');
      if(piece || group)check(m.facts.kind==='product' && /^[a-f0-9]{64}$/.test(m.request_sha256),'product');
      if(piece)check(Number.isInteger(m.parent) && m.parent>=0 && m.parent<index &&
        !('title' in m || 'body' in m || 'members' in m),'piece');
      if(group)check(Array.isArray(m.members) && m.members.length>0 && m.members.length<20 &&
        new Set([m.url,...m.members.map(r=>r.url)]).size===m.members.length+1 &&
        m.members.every((r,i)=>Number.isInteger(r.index) && r.index>(i?m.members[i-1].index:index) &&
          r.index<20 && text(r.url) && /^[a-f0-9]{64}$/.test(r.fingerprint)),'members');
      out={body};
      if(grant.account&&!piece)out.copy=await grant.copy({id,index,fingerprint});
    }
    if (action === '?select=history') {
      const after=grant.account&&request.body?(await command(request,80,true)).after:null;
      check(after==null||typeof after==='string'&&/^[a-f0-9]{32}$/.test(after),'cursor');
      const history = await grant.read(after);
      if(grant.account && history?.next)out.next=history.next;
      check(history?.scope === scope && history.offline === offline && Array.isArray(history.groups) &&
        history.groups.every(g => g.scope === scope && Array.isArray(g.rows)), 'binding');
      out.groups = [];
      for (const {request_id,rows} of history.groups) {
        const visible = [];
        for (const [index,row] of rows.entries()) {
          visible.push(await privateRow(grant,scope,request_id,row,index));
        }
        out.groups.push({request_id,rows:visible});
      }
    }
    authorized = false;
    const current = await verify(token);
    check(valid(current) && current.subject === subject && current.offline === offline && current.account===grant.account &&
      current.until===grant.until && current.previousEnd===grant.previousEnd &&
      (!out.body || currentCard(current,JSON.parse(out.body))), 'access');
    return response({...profile,...out});
  } catch { return response({error:'select_refused'}, authorized ? 409 : 403); }
}
