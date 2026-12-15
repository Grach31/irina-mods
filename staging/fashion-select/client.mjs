// Staged Select only. No global session, endpoint, publication or implicit enablement.
const encoder = new TextEncoder();
const fields = ['version', 'request_id', 'format', 'urls', 'wishes'];
const check = (ok, code) => { if (!ok) throw new Error(code); };
const text = value => typeof value === 'string' && !/[\uD800-\uDFFF]/u.test(value);

export function encodeBundle(bundle) {
  check(bundle && Object.getPrototypeOf(bundle) === Object.prototype &&
    Object.keys(bundle).every(key => fields.includes(key)), 'select_fields');
  const {version, request_id, format, urls, wishes} = bundle;
  check(version === 1 && typeof request_id === 'string' && /^[a-f0-9]{32}$/.test(request_id), 'select_id');
  check(['select_moda', 'select_fashion_daily'].includes(format), 'select_format');
  check(Array.isArray(urls) && urls.length >= 1 && urls.length <= 10 &&
    Array.from(urls).every(text), 'select_urls');
  const packet = {version, request_id, format, urls: Array.from(urls)};
  if (Object.hasOwn(bundle, 'wishes')) {
    check(text(wishes) && encoder.encode(wishes).length <= 1024, 'select_wishes');
    packet.wishes = wishes;
  }
  // URL and profile errors are per-row outcomes from GCC. Preserve order and exact text.
  const body = JSON.stringify(packet);
  check(encoder.encode(body).length <= 8192, 'select_packet_size');
  return body;
}

export async function checksum(body) {
  const bytes = await crypto.subtle.digest('SHA-256', encoder.encode(body));
  return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('');
}

export function projectReceipt(reply, packet, hash) {
  const {request_id, urls} = packet;
  check(reply?.offline === true && reply.request_id === request_id && reply.sha256 === hash,
    'select_receipt_mismatch');
  const {status, job_id} = reply;
  if (status === 'submitted') return {request_id, status, offline: true};
  check(Array.isArray(reply.rows) && reply.rows.length === urls.length, 'select_rows');
  const admitted = status === 'failed' ? 'failed' : 'waiting';
  const rows = Array.from(reply.rows, (row, index) => {
    const first = urls.indexOf(urls[index]);
    check(row?.index === index, 'select_order');
    if (first < index) {
      check(row.status === 'duplicate' && row.duplicate_of === first, 'select_duplicate');
      return {index, status: 'duplicate', duplicate_of: first};
    }
    check([admitted, 'invalid', 'unsupported', 'denied'].includes(row.status), 'select_row');
    if (packet.version === 2 && row.status === admitted) {
      check(['select_moda', 'select_fashion_daily'].includes(row.route), 'select_route');
      return {index, status:row.status, route:row.route};
    }
    return {index, status: row.status};
  });
  if (packet.version === 2) check(['queued','rejected'].includes(status), 'select_admission');
  const hasJob = rows.some(row => row.status === admitted);
  const mixed = rows.some(row => !['waiting', 'duplicate'].includes(row.status));
  check(hasJob ? typeof job_id === 'string' && /^[a-f0-9]{64}$/.test(job_id) &&
    ['queued', 'failed', mixed ? 'partial' : 'waiting'].includes(status)
    : job_id === null && status === 'rejected', 'select_status');
  return {request_id, job_id, status, rows, offline: true};
}

// The host supplies a sender capability bound to a verified session. The form never
// chooses subject, node, clock or an object path. Keep the same handle for retries.
export function createSelect({offline = false, sender} = {}) {
  check(offline === true && sender?.offline === true, 'select_disabled');
  return Object.freeze({
    prepare(bundle) {
      const body = bundle?.version === 2 ? encodeRequest(bundle) : encodeBundle(bundle);
      const packet = JSON.parse(body);
      const hash = checksum(body);
      return Object.freeze({
        async submit() {
          return projectReceipt(await sender.submit(body), packet, await hash);
        },
        async status() {
          return projectReceipt(await sender.status(packet.request_id), packet, await hash);
        }
      });
    }
  });
}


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
