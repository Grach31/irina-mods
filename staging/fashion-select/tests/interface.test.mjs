import {test} from 'node:test';
import assert from 'node:assert/strict';
import {encodeBundle, encodeRequest, V2_BYTES} from '../client.mjs';
import {stand, story, id} from './stand.mjs';

const request = {version:2, request_id:id, urls:[story]};
test('v2 exact ordered input, v1 stays limited', () => {
  const block = [story + '?a=2&b=3', 'bad', ...Array(18).fill(story)];
  const body = encodeRequest({...request, urls:block, wishes:'я'.repeat(512)});
  assert.deepEqual(JSON.parse(body).urls, block);
  assert.throws(() => encodeBundle({...request, version:1, format:'select_moda', urls:block}));
  for (const bad of [{urls:[]}, {urls:[...block, story]}, {urls:[undefined]}, {version:1},
    {format:'select_moda'}, {subject:'alice'}, {node:'node'}, {issued:1}, {wishes:'я'.repeat(512)+'a'}])
    assert.throws(() => encodeRequest({...request, ...bad}));
  const long = story + 'x'.repeat(V2_BYTES - Buffer.byteLength(encodeRequest(request)));
  assert.equal(Buffer.byteLength(encodeRequest({...request, urls:[long]})), V2_BYTES);
  assert.throws(() => encodeRequest({...request, urls:[long + 'y']}));
});

test('scoped, immutable, clocked admission with sender isolation', () => {
  const {box, sessions, time} = stand();
  const body = encodeRequest({...request, urls:Array(20).fill(story)});
  const a = box.sender('session-A'), b = box.sender('session-B');
  const first = a.submit(body);
  assert.deepEqual(first, a.submit(body));
  assert.throws(() => a.submit(encodeRequest(request)), /conflict/);
  assert.equal(a.verifiedSubject(), 'alice');
  assert.equal(b.verifiedSubject(), 'bob');
  b.submit(body);
  const reader = box.reader('read');
  const [p, q] = reader.list();
  assert.equal(reader.read(p).subject, 'alice');
  assert.equal(reader.read(q).subject, 'bob');
  for (const session of ['outside', 'read', null]) assert.throws(() => box.sender(session).verifiedSubject());
  assert.throws(() => box.reader('other').read(p));
  assert.throws(() => a.submit(' '.repeat(8193)), /size/);
  assert.throws(() => a.submit(JSON.stringify({...request, urls:Array(21).fill(story)})), /urls/);
  sessions.delete('session-A');
  assert.throws(() => a.verifiedSubject());
  assert.deepEqual(reader.list(), [q]);
  time.now += 300;
  assert.throws(() => b.submit(body), /expired/);
});

test('long, distinct v2 URLs preserve exact bytes after a lost response', () => {
  for (const n of [6, 20]) {
    const {box} = stand();
    const urls = Array.from({length:n}, (_, i) => (story+i).padEnd(2048,'x'));
    const body = encodeRequest({...request, urls, wishes:'я'.repeat(512)});
    assert(Buffer.byteLength(body) > 8192);
    const sender = box.sender('session-A'), reader = box.reader('read');
    assert.deepEqual(sender.submit(body), sender.submit(body));
    assert.equal(reader.list().length, 1);
    assert.equal(reader.read(reader.list()[0]).body, body);
    assert.throws(() => sender.submit('{"version":2,'.padEnd(V2_BYTES+1)), /size/);
  }
  const max = Array.from({length:20}, (_, i) => story + i + '🟢'.repeat(2048-story.length-String(i).length));
  const packet = encodeRequest({...request, urls:max, wishes:'\x01'.repeat(1024)});
  assert(Buffer.byteLength(packet) <= V2_BYTES);
});
