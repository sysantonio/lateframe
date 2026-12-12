import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { LateFrame } from '../src/lateframe.mjs';

function run(input, ...args) {
  return spawnSync(process.execPath, ['bin/compare.mjs', ...args], {
    input, encoding: 'utf8', cwd: new URL('../', import.meta.url),
  });
}

function rows(result) {
  assert.equal(result.status, 0, result.stderr);
  const [header, ...body] = result.stdout.trim().split('\n');
  const names = header.trim().split(/\s+/);
  return body.map(line => {
    const values = line.trim().split(/\s+/).map(Number);
    return Object.fromEntries(names.map((name, index) => [name, values[index]]));
  });
}

test('the 8s boundary rejects c7 while 9s admits it; extra retention costs state', () => {
  const input = readFileSync(new URL('../fixtures/demo.ndjson', import.meta.url), 'utf8');
  const report = rows(run(input));
  assert.deepEqual(report.map(r => [r.seconds, r.kept, r.corrections, r.tooLate, r.peakIds]), [
    [0, 6, 0, 3, 3], [3, 8, 2, 1, 6], [8, 8, 2, 1, 6], [9, 9, 3, 0, 7], [20, 9, 3, 0, 9],
  ]);
  for (const row of report) {
    assert.equal(row.kept + row.tooLate + row.duplicates + row.conflicts, 10);
    const engine = new LateFrame({ lateness: row.seconds });
    let peak = 0;
    for (const line of input.trim().split('\n')) {
      engine.push(JSON.parse(line));
      peak = Math.max(peak, engine.snapshot().retainedIds);
    }
    assert.equal(row.peakIds, peak);
  }
});

test('classifies retries separately and respects custom replay settings', () => {
  const input = [
    { partition: 'X', id: 'a', time: 1 },
    { partition: 'X', id: 'a', time: 2 },
    { partition: 'X', id: 'a', time: 1 },
    { partition: 'X', type: 'tick', time: 4 },
    { partition: 'X', id: 'b', time: 3 },
  ].map(event => JSON.stringify(event)).join('\r\n');
  assert.deepEqual(rows(run(input, '--partitions', 'X', '--disorder', '0',
    '--window', '4', '--lateness', '1,0,1')), [
    { seconds: 1, kept: 2, corrections: 1, tooLate: 0, duplicates: 1, conflicts: 1, peakIds: 2 },
    { seconds: 0, kept: 1, corrections: 0, tooLate: 1, duplicates: 1, conflicts: 1, peakIds: 1 },
  ]);
});

test('fails without a partial report or input dump', () => {
  for (const [input, error] of [
    ['\n{"partition":"A","time":0,"id":"ok"}\nprivate', /line 3: invalid JSON/],
    ['{"partition":"private","time":1}', /line 1: unknown partition/],
  ]) {
    const result = run(input);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, error);
    assert.doesNotMatch(result.stderr, /private/);
  }
  assert.equal(run('', '--lateness', '0,,3').status, 1);
});
