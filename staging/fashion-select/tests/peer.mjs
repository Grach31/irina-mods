// Bidirectional fixture over local stdin/stdout only. GCC requests each verified input.
import {createInterface} from 'node:readline';
import {stand, packet, story} from './stand.mjs';

const {box, client} = stand();
const product = 'https://tvoe.ru/product/trousers-gray-42/?color=gray&size=42';
const a = client('session-A').prepare({...packet, wishes: 'Для группы', urls: ['bad', story, story]});
const b = client('session-B').prepare({...packet, format: 'select_moda', urls: [product, product, 'bad']});
const reader = box.reader('read'), writer = box.writer('write');
const operations = {
  submit: async () => [await a.submit(), await b.submit()],
  list: () => reader.list(),
  read: ({path}) => reader.read(path),
  acknowledge: ({path, receipt}) => { writer.acknowledge(path, receipt); return true; },
  status: async () => [await a.status(), await b.status()]
};
for await (const line of createInterface({input: process.stdin})) {
  const request = JSON.parse(line);
  if (!Object.hasOwn(operations, request.op)) throw Error('unknown fixture operation');
  console.log(JSON.stringify(await operations[request.op](request)));
}
