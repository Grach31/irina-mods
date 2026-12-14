// Local stdin/stdout only. A server-owned session selects the sender capability.
import {createInterface} from 'node:readline';
import {stand} from './stand.mjs';
import {createSelect, checksum, encodeRequest, V2_BYTES} from '../client.mjs';

const {box, sessions, time} = stand();
time.now = Date.parse('2026-12-14T09:10:00Z') / 1000;
for (const actor of sessions.values()) actor.expires = time.now + 3600;
const reader = box.reader('read');
const writer = box.writer('write');
for await (const line of createInterface({input:process.stdin})) {
  try {
    const {op, session, path, body, receipt} = JSON.parse(line);
    const sender = () => box.sender(session);
    const ops = {
      list: () => reader.list(),
      read: () => reader.read(path),
      subject: () => sender().verifiedSubject(),
      submit: async () => {
        if (typeof body !== 'string' || Buffer.byteLength(body) > V2_BYTES ||
            !body.startsWith('{"version":2,')) throw Error('size or version');
        const input = JSON.parse(body);
        if (encodeRequest(input) !== body) throw Error('noncanonical');
        const handle = createSelect({offline:true, sender:sender()}).prepare(input);
        return {...await handle.submit(), sha256:await checksum(body)};
      },
      acknowledge: () => {
        writer.acknowledge(path, receipt);
        return sender().status(receipt.request_id);
      },
      revoke: () => sessions.delete(session)
    };
    if (!Object.hasOwn(ops, op)) throw Error('operation');
    console.log(JSON.stringify({value:await ops[op]()}));
  } catch {
    console.log(JSON.stringify({error:'refused'}));
  }
}
