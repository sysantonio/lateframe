import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { analyze, inspect, MAX_BYTES, MAX_RECORDS } from '../src/analyze.mjs';

const sample = readFileSync(new URL('../fixtures/demo.ndjson', import.meta.url), 'utf8');
const lines = rows => rows.map(row => JSON.stringify(row)).join('\r\n');
const single = { partitionKey: '', disorder: 0, choices: [0] };

test('discovers columns across records and measures distinct coverage', () => {
  assert.deepEqual(inspect('\uFEFF' + sample), ['id', 'partition', 'time', 'type']);
  const { records, clicks, ticks, unique, partitions, rows } = analyze(sample);
  assert.deepEqual([records, clicks, ticks, unique, partitions], [14, 10, 4, 9, ['A', 'B']]);
  assert.deepEqual(rows.find(r => r.seconds === 8), {
    seconds: 8, kept: 8, corrections: 2, tooLate: 1, duplicates: 1, conflicts: 0,
    peakIds: 6, missed: 1, coverage: 8 / 9,
  });
  assert.equal(rows.find(r => r.coverage === 1).seconds, 9);
});

test('late retries raise tooLate without overstating missed distinct clicks', () => {
  const text = lines([
    { id: 'a', time: 1 },
    { type: 'tick', time: 12 },
    { id: 'a', time: 1 },
    { id: 'b', time: 4 },
    { id: 'b', time: 4 },
  ]);
  const { rows } = analyze(text, { ...single, choices: [3, 0, 3] });
  assert.deepEqual(rows.map(r => [r.seconds, r.tooLate, r.missed, r.duplicates, r.coverage]), [
    [0, 3, 1, 0, 0.5], [3, 0, 0, 2, 1],
  ]);
});

test('maps custom columns, floors milliseconds and preserves arrival order', () => {
  const options = { idKey: 'event', timeKey: 'at', partitionKey: 'shard', disorder: 0, choices: [0] };
  const data = [
    { event: 0, at: '10000', shard: 2 },
    { event: 1, at: 9999, shard: 2 },
  ];
  const ms = analyze(lines(data), { ...options, unit: 'milliseconds' });
  assert.deepEqual(ms.partitions, ['2']);
  assert.equal(ms.rows[0].missed, 1);
  data[0].at = '1970-01-01T01:00:10+01:00';
  data[1].at = '1970-01-01T00:00:09.999Z';
  assert.deepEqual(analyze(lines(data), { ...options, unit: 'iso' }), ms);
});

test('reports invalid lines without echoing record values', () => {
  assert.throws(() => inspect('\n{}\nprivate'), /Line 3: invalid JSON/);
  assert.throws(() => analyze('[1,2]'), /Line 1: expected/);
  assert.throws(() => analyze('{"time":1}', single), /Line 1: check the ID/);
  assert.throws(() => analyze('{"type":"tick","time":1}', single), /at least one click/);
  for (const time of ['2024-02-30T12:00:00Z', '2024-01-01T10:10:10', 'invalid']) {
    assert.throws(() => analyze(lines([{ id: 1, time }]), { ...single, unit: 'iso' }), /Line 1: use ISO/);
  }
});

test('rejects ID changes after eviction and within a single second', () => {
  const input = [{ id: 0, time: 1 }, { type: 'tick', time: 30000 }, { id: '0', time: 2 }];
  assert.throws(() => analyze(lines(input), { ...single, unit: 'milliseconds' }), /Line 3: ID from line 1/);
  const cross = [{ id: 1, time: 0, partition: 'A' }, { id: 1, time: 0, partition: 'B' }];
  assert.throws(() => analyze(lines(cross)), /Line 2: ID from line 1/);
});

test('limits traces, column selections and policy sweeps', () => {
  assert.throws(() => inspect('é'.repeat(MAX_BYTES / 2 + 1)), /2 MiB/);
  assert.throws(() => inspect('{}\n'.repeat(MAX_RECORDS + 1)), /20,000 records/);
  assert.throws(() => analyze(sample, { choices: [] }), /lateness/);
  assert.throws(() => analyze(sample, { idKey: 'time' }), /separate columns/);
  assert.throws(() => analyze(sample, { windowSize: 0 }), /window/);
  assert.throws(() => analyze(sample, { partitionKey: 'constructor' }), /partition column/);
});
