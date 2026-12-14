// Local stdin/stdout only. A server-owned session selects the sender capability.
import {createInterface} from 'node:readline';
import {stand} from './stand.mjs';

const {box, sessions, time} = stand();
time.now = Date.parse('2026-12-14T09:10:00Z') / 1000;
for (const actor of sessions.values()) actor.expires = time.now + 3600;
const reader = box.reader('read');
for await (const line of createInterface({input:process.stdin})) {
  try {
    const {op, session, path, body} = JSON.parse(line);
    const sender = () => box.sender(session);
    const ops = {
      list: () => reader.list(),
      read: () => reader.read(path),
      subject: () => sender().verifiedSubject(),
      submit: () => sender().submit(body),
      revoke: () => sessions.delete(session)
    };
    if (!Object.hasOwn(ops, op)) throw Error('operation');
    console.log(JSON.stringify({value:ops[op]()}));
  } catch {
    console.log(JSON.stringify({error:'refused'}));
  }
}
