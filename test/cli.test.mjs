import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';

function run(input, ...args) {
  return spawnSync(process.execPath, ['bin/lateframe.mjs', ...args], {
    input, encoding: 'utf8', cwd: new URL('../', import.meta.url),
  });
}

test('CLI and browser fixtures replay identically, including end of input', () => {
  const input = readFileSync(new URL('../fixtures/demo.ndjson', import.meta.url));
  const result = run(input);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, run('', '--demo').stdout);
  const lines = result.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(lines.length, 15);
  assert.equal(lines[5].status, 'correction');
  assert.equal(lines.at(-1).status, 'finished');
});

test('CLI flags configure the window and terminal flush', () => {
  const result = run('{"id":"X","time":7,"partition":"p"}', '--partitions', 'p',
    '--disorder', '0', '--window', '5', '--lateness', '0');
  assert.equal(result.status, 0, result.stderr);
  const lines = result.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(lines[0].watermark, 7);
  assert.deepEqual(lines[1].updates, [{ start: 5, end: 10, count: 1, version: 1, final: true }]);
});

test('CLI rejects malformed lines without flushing partial counts as final', () => {
  const result = run('{"id":"X","time":7,"partition":"A"}\n\n{broken');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /line 3: invalid JSON/);
  assert.doesNotMatch(result.stdout, /finished/);
  assert.equal(run('', '--window', '1.5').status, 1);
});
