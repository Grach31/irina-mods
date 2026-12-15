// In-memory, server-side role fixture. Never included in the Mini App.
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {encodeBundle, encodeRequest, V2_BYTES, projectReceipt} from '../client.mjs';

const check = (ok, code) => { if (!ok) throw new Error(code); };
const identity = x => typeof x === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(x);
const key = (subject, id) => 'select-input/' + subject + '/' + id + '.json';

// Compare the original admission even when a delayed acknowledgement follows a final status.
function admission(receipt) {
  return {...receipt, status: 'queued', rows: receipt.rows.map(row =>
    row.status === 'failed' ? {...row, status: 'waiting'} : row)};
}

export function mailbox({authenticate, binding, clock, ttl, rate, windowSeconds}) {
  check([ttl, rate, windowSeconds].every(n => Number.isSafeInteger(n) && n > 0), 'policy');
  const objects = new Map(), receipts = new Map(), origin = new WeakMap();
  function now() {
    const t = clock();
    check(Number.isSafeInteger(t) && t >= 0, 'clock');
    return t;
  }
  function principal(session, role) {
    const actor = authenticate(session);
    check(actor?.role === role && identity(actor.id) && actor.expires > now(), 'access');
    return actor.id;
  }
  function sender(session) {
    const subject = principal(session, 'sender');
    function scope() {
      check(principal(session, 'sender') === subject, 'access');
      const node = binding(subject);
      check(identity(node), 'access');
      return node;
    }
    return Object.freeze({
      offline: true,
      verifiedSubject() { scope(); return subject; },
      submit(body) {
        const node = scope();
        check(typeof body === 'string' &&
          Buffer.byteLength(body) <= (body.startsWith('{"version":2,') ? V2_BYTES : 8192), 'size');
        const packet = JSON.parse(body);
        // Only canonical bytes produced by this staged sender, including exact URL strings.
        check((packet.version === 2 ? encodeRequest(packet) : encodeBundle(packet)) === body, 'noncanonical');
        const path = key(subject, packet.request_id);
        const old = objects.get(path);
        if (old) {
          check(old.node === node && old.body === body, 'conflict');
        } else {
          const issued = now();
          const recent = [...objects.values()].filter(x =>
            x.subject === subject && x.issued > issued - windowSeconds);
          check(recent.length < rate, 'rate');
          objects.set(path, Object.freeze({subject, node, issued, expires: issued + ttl, body,
            sha256: createHash('sha256').update(body).digest('hex')}));
          origin.set(objects.get(path), session);
        }
        return this.status(packet.request_id);
      },
      status(id) {
        const node = scope();
        check(typeof id === 'string' && /^[0-9a-f]{32}$/.test(id), 'id');
        const path = key(subject, id), item = objects.get(path);
        check(visible(item, node), 'access');
        const receipt = receipts.get(path);
        if (receipt) {
          const result = structuredClone(receipt);
          delete result.input_path;
          return result;
        }
        check(now() >= item.issued && now() < item.expires, 'expired');
        return {offline: true, request_id: id, sha256: item.sha256, status: 'submitted'};
      }
    });
  }

  function visible(item, node) {
    if (!item || item.node !== node || binding(item.subject) !== node) return false;
    const actor = authenticate(origin.get(item));
    return actor?.role === 'sender' && actor.id === item.subject && actor.expires > now();
  }
  function reader(session) {
    return Object.freeze({
      list() {
        const node = principal(session, 'reader');
        return [...objects.keys()].filter(path => visible(objects.get(path), node));
      },
      read(path) {
        const item = objects.get(path);
        check(visible(item, principal(session, 'reader')), 'access');
        // Expired objects remain readable for reconciliation only. GCC fences new work.
        return {...item};
      }
    });
  }
  function writer(session) {
    return Object.freeze({
      acknowledge(path, receipt) {
        const item = objects.get(path);
        check(visible(item, principal(session, 'writer')), 'access');
        check(receipt?.offline === true && receipt.input_path === path && receipt.sha256 === item.sha256 &&
          path === key(item.subject, receipt.request_id), 'binding');
        const projected = projectReceipt(receipt, JSON.parse(item.body), item.sha256);
        check(projected.status !== 'submitted' && isDeepStrictEqual(receipt,
          {...projected, input_path: path, sha256: item.sha256}), 'receipt');
        const old = receipts.get(path);
        if (old) {
          if (isDeepStrictEqual(old, receipt)) return;
          check(old.job_id && isDeepStrictEqual(admission(old), admission(receipt)), 'conflict');
          if (receipt.status === 'queued') return;
          check(old.status === 'queued', 'conflict');
        }
        // Keep the private path inside the fixture, never return it to the sender.
        receipts.set(path, structuredClone(receipt));
      }
    });
  }
  return {sender, reader, writer};
}
