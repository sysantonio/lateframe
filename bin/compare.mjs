#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { LateFrame } from '../src/lateframe.mjs';

const usage = `Usage: node bin/compare.mjs [options] < events.ndjson
  --lateness 0,3,8,9,20    Allowed lateness values to compare (seconds)
  --window 10              Window width in seconds
  --disorder 2             Per-partition watermark delay in seconds
  --partitions A,B         Comma-separated source names`;

function seconds(value) {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new Error('times must be non-negative safe integers in seconds');
  }
  return Number(value);
}

function trial(options) {
  const engine = new LateFrame(options);
  const row = {
    seconds: options.lateness, kept: 0, corrections: 0, tooLate: 0,
    duplicates: 0, conflicts: 0, peakIds: 0,
  };
  // Every accepted ID lives in one window until its final update.
  // Accounting for evictions this way avoids sorting a full snapshot per input.
  let finalized = 0;
  function recordFinals(updates) {
    for (const update of updates) {
      if (update.final) finalized += update.count;
    }
  }
  return {
    push(event) {
      const { status, updates } = engine.push(event);
      if (status === 'accepted' || status === 'correction') row.kept++;
      if (status === 'correction') row.corrections++;
      if (status === 'too-late') row.tooLate++;
      if (status === 'duplicate') row.duplicates++;
      if (status === 'conflict') row.conflicts++;
      recordFinals(updates);
      row.peakIds = Math.max(row.peakIds, row.kept - finalized);
    },
    finish() {
      recordFinals(engine.finish().updates);
      if (finalized !== row.kept) throw new Error('final counts do not match kept clicks');
      return row;
    },
  };
}

function print(rows) {
  const table = [Object.keys(rows[0]), ...rows.map(row => Object.values(row).map(String))];
  const widths = table[0].map((_, i) => Math.max(...table.map(row => row[i].length)));
  for (const row of table) {
    console.log(row.map((value, i) => value.padStart(widths[i])).join('  '));
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    lateness: { type: 'string', default: '0,3,8,9,20' },
    window: { type: 'string', default: '10' },
    disorder: { type: 'string', default: '2' },
    partitions: { type: 'string', default: 'A,B' },
    help: { type: 'boolean' },
  } });
  if (values.help) return console.log(usage);

  const options = {
    partitions: values.partitions.split(',').map(s => s.trim()),
    windowSize: seconds(values.window),
    disorder: seconds(values.disorder),
  };
  const choices = new Set(values.lateness.split(',').map(seconds));
  const trials = Array.from(choices, lateness => trial({ ...options, lateness }));
  let line = 0;
  for await (const input of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    line++;
    if (!input.trim()) continue;
    try {
      const event = JSON.parse(input);
      for (const run of trials) run.push(event);
    } catch (error) {
      const reason = error instanceof SyntaxError ? 'invalid JSON' : error.message;
      throw new Error(`line ${line}: ${reason}`);
    }
  }
  print(trials.map(run => run.finish()));
}

process.stdout.on('error', error => {
  if (error.code === 'EPIPE') process.exit(0);
  throw error;
});

main().catch(error => {
  console.error(`compare: ${error.message}`);
  process.exitCode = 1;
});
