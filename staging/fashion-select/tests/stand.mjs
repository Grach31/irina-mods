import {createSelect} from '../client.mjs';
import {mailbox} from './mailbox.mjs';

export const id = 'a'.repeat(32);
export const story = 'https://hmgroup.com/news/test-story/';
export const packet = {version: 1, request_id: id, format: 'select_fashion_daily', urls: [story]};

export function stand() {
  const sessions = new Map([
    ['session-A', {id: 'alice', role: 'sender', expires: 2000}],
    ['session-B', {id: 'bob', role: 'sender', expires: 2000}],
    ['outside', {id: 'carol', role: 'sender', expires: 2000}],
    ['read', {id: 'node', role: 'reader', expires: 2000}],
    ['other', {id: 'elsewhere', role: 'reader', expires: 2000}],
    ['write', {id: 'node', role: 'writer', expires: 2000}]
  ]);
  const grants = new Map([['alice', 'node'], ['bob', 'node']]);
  const time = {now: 1000};
  const box = mailbox({authenticate: session => sessions.get(session), binding: s => grants.get(s),
    clock: () => time.now, ttl: 300, rate: 2, windowSeconds: 60});
  const client = session => createSelect({offline: true, sender: box.sender(session)});
  return {sessions, grants, time, box, client};
}
