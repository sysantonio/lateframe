import assert from 'node:assert/strict';
import { test } from 'node:test';
import { demo } from '../fixtures/demo.mjs';
import { LateFrame } from '../src/lateframe.mjs';

const click = (id, time, partition = 'A') => ({ id, partition, time });
const tick = (time, partition = 'A') => ({ type: 'tick', partition, time });
const single = (options = {}) => new LateFrame({ partitions: ['A'], disorder: 0, ...options });

test('a late click revises the count once; finalization is a separate upsert', () => {
  const engine = new LateFrame();
  const results = demo.map(event => engine.push(event));
  assert.deepEqual(results.map(result => result.watermark),
    [null, 2, 5, 5, 12, 12, 12, 18, 18, 20, 20, 22, 28, 38]);
  const rows = results.flatMap(result => result.updates);
  assert.deepEqual(rows.slice(0, 3), [
    { start: 0, end: 10, count: 2, version: 1, final: false },
    { start: 0, end: 10, count: 3, version: 2, final: false },
    { start: 0, end: 10, count: 3, version: 3, final: true },
  ]);
  assert.deepEqual(rows.filter(row => row.final).map(row => row.count), [3, 3, 2]);
  assert.equal(engine.snapshot().retainedIds, 0);
  assert.equal(results[3].status, 'duplicate');
  assert.equal(results[8].status, 'too-late');
});

test('all partitions must report progress; snapshots cannot mutate internal state', () => {
  const engine = new LateFrame();
  engine.push(click('x', 1));
  engine.push(tick(500));
  const snapshot = engine.snapshot();
  assert.equal(snapshot.watermark, null);
  snapshot.partitions.A = 0;
  snapshot.windows[0].count = 7;
  assert.equal(engine.push(tick(12, 'B')).updates[0].count, 1);
  assert.equal(engine.snapshot().partitions.A, 498);
  assert.equal(engine.push(tick(3, 'B')).watermark, 10);
});

test('even a different timestamp on a retained ID cannot move the watermark', () => {
  const engine = single();
  engine.push(click('x', 5));
  const before = engine.snapshot();
  assert.equal(engine.push(click('x', 500)).status, 'conflict');
  assert.deepEqual(engine.snapshot(), before);
  engine.push(tick(18));
  assert.equal(engine.push(click('x', 5)).status, 'too-late');
  assert.equal(engine.push(click('x', 500)).status, 'accepted');
});

test('a correction may create a previously empty window', () => {
  const engine = single();
  engine.push(tick(17));
  const result = engine.push(click('first', 9));
  assert.equal(result.status, 'correction');
  assert.deepEqual(result.updates, [{ start: 0, end: 10, count: 1, version: 1, final: false }]);
  assert.equal(engine.push(tick(18)).updates[0].final, true);
  assert.equal(engine.push(click('second', 9)).status, 'too-late');
});

test('zero grace, half-open boundaries, terminal flush and idempotent finish', () => {
  const engine = single({ lateness: 0 });
  engine.push(click('x', 9));
  assert.deepEqual(engine.push(click('y', 10)).updates,
    [{ start: 0, end: 10, count: 1, version: 1, final: true }]);
  assert.deepEqual(engine.finish().updates,
    [{ start: 10, end: 20, count: 1, version: 1, final: true }]);
  assert.deepEqual(engine.finish().updates, []);
  assert.equal(engine.snapshot().finished, true);
  assert.throws(() => engine.push(tick(50)), /after finish/);
});

test('invalid configuration and malformed records fail before state changes', () => {
  for (const config of [
    { partitions: [] }, { partitions: ['A', 'A'] }, { windowSize: 0 },
    { lateness: -1 }, { disorder: 0.1 }, { partitions: [' '] },
  ]) assert.throws(() => new LateFrame(config));
  const engine = single();
  const initial = engine.snapshot();
  for (const input of [
    null, tick(-1), click('a', 1, 'B'), click('', 0), click('x', Number.MAX_SAFE_INTEGER),
    { ...tick(5), id: 'x' }, { ...click('x', 5), type: 'tap' },
  ]) assert.throws(() => engine.push(input));
  assert.deepEqual(engine.snapshot(), initial);
});

// The oracle rescans the full admitted history. It has no priority queue, clock
// cache or ID eviction, so it can catch errors in all three optimizations.
test('seeded streams agree with a full-history oracle at every prefix', () => {
  for (let seed = 1; seed <= 40; seed++) {
    let state = seed;
    const random = n => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return Math.floor((state / 2 ** 32) * n);
    };
    const partitions = ['A', 'B', 'C'];
    const windowSize = 1 + random(15), lateness = random(35), disorder = random(10);
    const engine = new LateFrame({ partitions, windowSize, lateness, disorder });
    const history = [], arrivals = [], sink = new Map();
    let frontier = null;
    const startOf = event => Math.floor(event.time / windowSize) * windowSize;
    for (let step = 0; step <= 180; step++) {
      const trace = `seed=${seed} step=${step}`;
      const done = step === 180;
      let result;
      if (!done) {
        const partition = partitions[random(3)];
        const time = Math.max(0, step * 2 + random(85) - 50);
        const event = arrivals.length && random(5) === 0 ? arrivals[random(arrivals.length)]
          : random(5) === 0 ? tick(time, partition) : click(String(step), time, partition);
        arrivals.push(event);
        const end = startOf(event) + windowSize;
        let expected = 'accepted';
        if (event.type === 'tick') expected = 'tick';
        else if (frontier !== null && end + lateness <= frontier) expected = 'too-late';
        else if (history.includes(event)) expected = 'duplicate';
        else if (frontier !== null && end <= frontier) expected = 'correction';
        if (!['duplicate', 'too-late'].includes(expected)) history.push(event);
        result = engine.push(event);
        assert.equal(result.status, expected, trace);
        const clocks = partitions.map(key => history.filter(e => e.partition === key).map(e => e.time));
        frontier = clocks.some(times => !times.length) ? null
          : Math.max(0, Math.min(...clocks.map(times => Math.max(...times))) - disorder);
        assert.equal(result.watermark, frontier, trace);
      } else {
        result = engine.finish();
        frontier = Infinity;
      }

      for (const row of result.updates) {
        const old = sink.get(row.start);
        assert.ok(!old?.final, trace);
        assert.equal(row.version, (old?.version ?? 0) + 1, trace);
        assert.ok(!old || row.count > old.count || row.final, trace);
        sink.set(row.start, row);
      }
      const counts = new Map();
      for (const event of history) {
        if (event.type === 'tick') continue;
        const start = startOf(event);
        counts.set(start, (counts.get(start) ?? 0) + 1);
      }
      let retained = 0, emitted = 0;
      for (const [start, count] of counts) {
        const end = start + windowSize;
        const final = frontier !== null && frontier >= end + lateness;
        if (!final) retained += count;
        if (frontier !== null && frontier >= end) {
          emitted++;
          const row = sink.get(start);
          assert.equal(row?.count, count, trace);
          assert.equal(row.final, final, trace);
        }
      }
      assert.equal(sink.size, emitted, trace);
      assert.equal(engine.snapshot().retainedIds, retained, trace);
    }
  }
});
