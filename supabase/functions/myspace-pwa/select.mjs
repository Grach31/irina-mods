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

export async function selectRequest(request, headers, verify = null) {
  const h = {...headers, 'Cache-Control':'no-store', 'Access-Control-Allow-Headers':'authorization,content-type'};
  const response = (value, status=200) => Response.json(value, {status, headers:h});
  if (request.method === 'OPTIONS') return new Response(null, {status:204, headers:h});
  const action = new URL(request.url).search;
  if (!verify || request.method !== 'POST' || !['?select=profile','?select=submit','?select=receipt','?select=history'].includes(action))
    return response({error:'select_disabled'}, 403);
  let authorized = false;
  try {
    const token = /^Bearer ([^\s]+)$/.exec(request.headers.get('authorization') || '')?.[1];
    check(token, 'access');
    const grant = await verify(token);
    const valid = g => g?.access === 'select:own' && typeof g.subject === 'string' &&
      /^[a-z0-9][a-z0-9_-]{0,63}$/.test(g.subject) && Number.isSafeInteger(g.expires) &&
      Date.now() < g.expires && typeof g.offline === 'boolean';
    check(valid(grant), 'access');
    authorized = true;
    const {subject,offline} = grant;
    const scope = await sha(encoder.encode(JSON.stringify(['select-profile', subject])));
    const profile = {scope, offline, channel:'select_v2'};
    let out = {};
    if (action === '?select=submit' || action === '?select=receipt') {
      const {id,bytes,hash} = await snapshot(request);
      check(valid(grant), 'access');
      const ack = action === '?select=submit' ? await grant.put(id, bytes) : await grant.receipt(id, hash);
      check(ack?.scope === scope && ack.request_id === id && ack.sha256 === hash &&
        ['submitted','queued','rejected','expired'].includes(ack.status) && (ack.status === 'queued' ?
          /^[a-f0-9]{64}$/.test(ack.job_id) : ack.job_id == null), 'binding');
      out = {request_id:id, sha256:hash, status:ack.status, job_id:ack.job_id ?? null};
    }
    if (action === '?select=history') {
      const history = await grant.read();
      check(history?.scope === scope && history.offline === offline && Array.isArray(history.groups) &&
        history.groups.every(g => g.scope === scope && Array.isArray(g.rows) &&
          (offline || !g.rows.some(row => row.draft || row.status === 'fixture_confirmed'))), 'binding');
      out.groups = history.groups.map(({request_id,rows}) => ({request_id, rows}));
    }
    authorized = false;
    const current = await verify(token);
    check(valid(current) && current.subject === subject && current.offline === offline, 'access');
    return response({...profile,...out});
  } catch { return response({error:'select_refused'}, authorized ? 409 : 403); }
}
