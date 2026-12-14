import {test} from 'node:test';
import assert from 'node:assert/strict';
import {stand, story, id} from './stand.mjs';
import {encodeRequest, createSelect} from '../client.mjs';

function admission() {
  const {box, sessions, grants, time} = stand();
  const sender = box.sender('session-A');
  const writer = box.writer('write');
  const body = encodeRequest({version:2, request_id:id, urls:[story, 'bad', story]});
  const first = sender.submit(body);
  const [path] = box.reader('read').list();
  const receipt = {...first, input_path:path, status:'queued', job_id:'b'.repeat(64), rows:[
    {index:0, status:'waiting', route:'select_fashion_daily'},
    {index:1, status:'invalid'}, {index:2, status:'duplicate', duplicate_of:0}
  ]};
  return {sender, writer, receipt, body, box, sessions, grants, time, path};
}

test('v2 acknowledges one committed admission and preserves the parser candidate', () => {
  const {sender, writer, receipt, body, time, path} = admission();
  writer.acknowledge(path, receipt);
  const {input_path, ...visible} = receipt;
  assert.equal(input_path, path);
  time.now += 300;
  writer.acknowledge(path, receipt);
  assert.deepEqual(sender.submit(body), visible);
  assert.throws(() => writer.acknowledge(path, {...receipt, job_id:'c'.repeat(64)}));
  assert.throws(() => writer.acknowledge(path, {...receipt, status:'partial'}));
  const changed = structuredClone(receipt);
  changed.rows[0].route = 'select_moda';
  assert.throws(() => writer.acknowledge(path, changed));
});

test('wrong role, missing route, revoked or expired sessions never confirm', () => {
  const {sender, writer, receipt, path, box, sessions, time} = admission();
  const missing = structuredClone(receipt);
  delete missing.rows[0].route;
  assert.throws(() => writer.acknowledge(path, missing));
  assert.throws(() => box.writer('other').acknowledge(path, receipt));
  assert.throws(() => box.sender('session-B').status(id));
  assert.throws(() => box.sender(null).status(id));
  sessions.delete('write');
  assert.throws(() => writer.acknowledge(path, receipt));
  time.now = 2000;
  assert.throws(() => sender.status(id));
  assert.throws(() => box.reader('read').read(path));
});

test('revocation after receipt closes replay, including the node reader', () => {
  const {sender, writer, receipt, path, box, grants, body} = admission();
  writer.acknowledge(path, receipt);
  grants.delete('alice');
  assert.throws(() => sender.submit(body));
  assert.throws(() => sender.status(id));
  assert.deepEqual(box.reader('read').list(), []);
  assert.throws(() => writer.acknowledge(path, receipt));
});

test('the 9.2 client can resume an exact v2 admission, without exposing the private path', async () => {
  const {sender, writer, receipt, body, path} = admission();
  const handle = createSelect({offline:true, sender}).prepare(JSON.parse(body));
  assert.equal((await handle.submit()).status, 'submitted');
  writer.acknowledge(path, receipt);
  const a = await handle.status();
  assert.equal(a.status, 'queued');
  assert.equal(a.rows[0].route, 'select_fashion_daily');
  assert(!('input_path' in a));
  assert.deepEqual(await handle.submit(), a);
});
