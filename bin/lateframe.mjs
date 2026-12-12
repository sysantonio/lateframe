#!/usr/bin/env node
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { demo } from '../fixtures/demo.mjs';
import { LateFrame } from '../src/lateframe.mjs';

const help = `Usage: node bin/lateframe.mjs [options] < events.ndjson

  --demo                replay built-in sample instead of stdin
  --partitions A,B      comma-separated source partitions
  --window 10           width in seconds
  --disorder 2          delay behind each partition's highest timestamp
  --lateness 8          correction period after window close
  --help                show this text

Input lines: {"id":"c1","partition":"A","time":4} or {"type":"tick","partition":"A","time":20}
Output: one JSON object per event with line, status, watermark and updates.
EOF emits one extra object with status "finished" and any remaining final counts.`;

async function emit(result) {
  if (!process.stdout.write(JSON.stringify(result) + '\n')) await once(process.stdout, 'drain');
}

async function main() {
  const { values } = parseArgs({ options: {
    demo: { type: 'boolean' },
    help: { type: 'boolean' },
    partitions: { type: 'string', default: 'A,B' },
    window: { type: 'string', default: '10' },
    disorder: { type: 'string', default: '2' },
    lateness: { type: 'string', default: '8' },
  } });
  if (values.help) return console.log(help);
  const number = key => {
    if (!/^\d+$/.test(values[key])) throw new Error(`--${key} requires integer seconds`);
    return Number(values[key]);
  };
  const engine = new LateFrame({
    partitions: values.partitions.split(',').map(key => key.trim()),
    windowSize: number('window'),
    disorder: number('disorder'),
    lateness: number('lateness'),
  });

  const source = values.demo ? demo.map(event => JSON.stringify(event))
    : createInterface({ input: process.stdin, crlfDelay: Infinity });
  let line = 0;
  for await (const raw of source) {
    line++;
    if (!raw.trim()) continue;
    let result;
    try {
      result = engine.push(JSON.parse(raw));
    } catch (err) {
      const reason = err instanceof SyntaxError ? 'invalid JSON' : err.message;
      throw new Error(`line ${line}: ${reason}`);
    }
    await emit({ line, ...result });
  }
  await emit(engine.finish());
}

process.stdout.on('error', error => {
  if (error.code === 'EPIPE') process.exit(0);
  throw error;
});

main().catch(error => {
  console.error(`lateframe: ${error.message}`);
  process.exitCode = 1;
});
