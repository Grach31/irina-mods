import assert from 'node:assert/strict';
import test from 'node:test';
import {createSelect, encodeBundle} from '../client.mjs';
import {stand, packet, story, id} from './stand.mjs';

test('route off and strict sender fields', () => {
  const {box} = stand();
  assert.throws(() => createSelect(), /disabled/);
  assert.throws(() => createSelect({sender: box.sender('session-A')}), /disabled/);
  for (const bad of [{version: '1'}, {request_id: 'a'}, {format: 'other'}, {urls: [1]},
    {subject: 'alice'}, {owner: true}, {issued: 0}, {node: 'node'}, {wishes: null},
    {urls: ['\ud800']}, {urls: Array(2)}]) {
    assert.throws(() => encodeBundle({...packet, ...bad}));
  }
  const sender = box.sender('session-A');
  assert.throws(() => sender.submit('{"version":1,' + encodeBundle(packet).slice(1)), /noncanonical/);
  assert.throws(() => sender.submit(' '.repeat(8193)), /size/);
  assert.deepEqual(box.reader('read').list(), []);
});

test('UTF-8 byte boundaries apply independently, order and exact text survive', () => {
  for (const n of [0, 11]) assert.throws(() => encodeBundle({...packet, urls: Array(n).fill(story)}));
  for (const n of [1, 10]) {
    const body = encodeBundle({...packet, urls: Array(n).fill(story), wishes: 'я'.repeat(512)});
    assert.equal(JSON.parse(body).urls.length, n);
  }
  assert.throws(() => encodeBundle({...packet, wishes: 'я'.repeat(512) + 'x'}), /wishes/);
  const large = {...packet, urls: Array(10).fill(story), wishes: 'я'.repeat(512)};
  const spare = 8192 - Buffer.byteLength(encodeBundle(large));
  large.urls = large.urls.map((s, i) => s + 'x'.repeat(Math.floor(spare/10) + (i < spare%10 ? 1 : 0)));
  assert.equal(Buffer.byteLength(encodeBundle(large)), 8192);
  large.urls[0] += 'x';
  assert.throws(() => encodeBundle(large), /packet_size/);
  const urls = ['bad', story + '?b=2&a=1', story + '?a=1&b=2', 'bad'];
  assert.deepEqual(JSON.parse(encodeBundle({...packet, urls})).urls, urls);
});

test('two subjects, one request ID, read-only node, separate immutable objects', async () => {
  const {client, box} = stand();
  const a = client('session-A').prepare(packet);
  const b = client('session-B').prepare({...packet, wishes: 'другое'});
  const first = await a.submit();
  assert.equal(first.status, 'submitted');
  await assert.rejects(b.status(), /access/);
  await b.submit();
  const reader = box.reader('read');
  const [p, q] = reader.list();
  assert.equal(reader.list().length, 2);
  assert.equal(reader.submit, undefined);
  assert.equal(reader.acknowledge, undefined);
  assert.equal(box.sender('session-A').read, undefined);
  assert.equal(box.writer('write').read, undefined);
  const captured = reader.read(p);
  assert.equal(captured.subject, 'alice');
  assert.equal(captured.node, 'node');
  assert.equal(captured.issued, 1000);
  assert.equal(captured.expires, 1300);
  assert.equal(reader.read(q).subject, 'bob');
  captured.body = 'changed';
  assert.equal(reader.read(p).body, encodeBundle(packet));
  assert.deepEqual(await a.submit(), first);
  await assert.rejects(client('session-A').prepare({...packet, wishes: 'changed'}).submit(), /conflict/);
  assert.throws(() => box.writer('write').acknowledge(q,
    {...first, sha256: captured.sha256}), /binding/);
  assert.deepEqual(box.reader('other').list(), []);
  assert.throws(() => box.reader('other').read(p), /access/);
  assert.throws(() => reader.read(p + '.jpg'), /access/);
  assert.throws(() => box.reader('write').read(p), /access/);
  assert.throws(() => box.writer('read').acknowledge(p, first), /access/);
});

test('deny anonymous, unrelated, revoked, expired and reassigned access', async () => {
  const {client, sessions, grants, box, time} = stand();
  for (const session of [null, 'missing', 'read']) assert.throws(() => client(session), /access/);
  await assert.rejects(client('outside').prepare(packet).submit(), /access/);
  const handle = client('session-A').prepare(packet);
  sessions.get('session-A').expires = 1000;
  await assert.rejects(handle.submit(), /access/);
  sessions.get('session-A').expires = 2000;
  await handle.submit();
  const reader = box.reader('read'), [path] = reader.list();
  grants.delete('alice');
  assert.throws(() => reader.read(path), /access/);
  await assert.rejects(handle.status(), /access/);
  grants.set('alice', 'elsewhere');
  assert.throws(() => reader.read(path), /access/);
  assert.throws(() => box.reader('other').read(path), /access/);
  grants.set('alice', 'node');
  time.now = 1300;
  await assert.rejects(handle.submit(), /expired/);
  assert.equal(reader.read(path).expires, 1300);
  sessions.delete('session-A');
  assert.throws(() => reader.read(path), /access/);
  await assert.rejects(handle.status(), /access/);
  sessions.delete('read');
  assert.throws(() => reader.list(), /access/);
});

test('same bytes across subjects never cross-bind, late queue replay cannot undo failure', async () => {
  const {client, box} = stand();
  const a = client('session-A').prepare(packet), b = client('session-B').prepare(packet);
  await a.submit();
  await b.submit();
  const reader = box.reader('read'), [path, foreign] = reader.list();
  const writer = box.writer('write');
  const receipt = {request_id: id, input_path: path, job_id: '1'.repeat(64),
    sha256: reader.read(path).sha256, rows: [{index: 0, status: 'waiting'}],
    offline: true, status: 'queued'};
  assert.throws(() => writer.acknowledge(foreign, receipt), /binding/);
  writer.acknowledge(path, receipt);
  const failed = {...receipt, status: 'failed', rows: [{index: 0, status: 'failed'}]};
  writer.acknowledge(path, failed);
  writer.acknowledge(path, failed);
  writer.acknowledge(path, receipt);
  assert.equal((await a.status()).status, 'failed');
  assert.equal((await b.status()).status, 'submitted');
  assert.equal(box.sender('session-A').status(id).input_path, undefined);
});

test('server rate is per subject and identical replay remains free', async () => {
  const {client, time} = stand();
  const a = client('session-A');
  const first = a.prepare(packet);
  await first.submit();
  await a.prepare({...packet, request_id: 'b'.repeat(32)}).submit();
  await first.submit();
  const third = a.prepare({...packet, request_id: 'c'.repeat(32)});
  await assert.rejects(third.submit(), /rate/);
  await client('session-B').prepare(packet).submit();
  time.now += 60;
  assert.equal((await third.submit()).status, 'submitted');
});

test('status accepts only bound offline outcomes, never delivery', async () => {
  const {box, client} = stand();
  const h = client('session-A').prepare(packet);
  await h.submit();
  const reader = box.reader('read'), [path] = reader.list();
  const receipt = {request_id: id, input_path: path, job_id: '1'.repeat(64), sha256: reader.read(path).sha256,
    rows: [{status: 'waiting', index: 0}], offline: true, status: 'queued'};
  const writer = box.writer('write');
  writer.acknowledge(path, receipt);
  assert.equal((await h.status()).status, 'queued');
  writer.acknowledge(path, {...receipt, status: 'waiting'});
  assert.equal((await h.status()).status, 'waiting');
  writer.acknowledge(path, receipt);
  assert.equal((await h.status()).status, 'waiting');
  assert.throws(() => writer.acknowledge(path, {...receipt, job_id: '2'.repeat(64)}), /conflict/);
  assert.throws(() => writer.acknowledge(path, {...receipt, status: 'failed',
    rows: [{index: 0, status: 'failed'}]}), /conflict/);
  assert.throws(() => writer.acknowledge(path, {...receipt, delivered: true}), /receipt/);
  assert.throws(() => writer.acknowledge(path, {...receipt, status: 'delivered'}), /select_status/);
  for (const bad of [{offline:false}, {status:'delivered'}, {request_id:'b'.repeat(32)},
    {sha256:'bad'}, {rows:[]}, {rows:[{index:1,status:'waiting'}]}, {status:'partial'}]) {
    const sender = {offline: true, status: () => ({...receipt, ...bad})};
    await assert.rejects(createSelect({offline:true, sender}).prepare(packet).status(), /select_/);
  }
});
