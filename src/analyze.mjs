import { LateFrame } from './lateframe.mjs';

export const MAX_BYTES = 2 * 1024 * 1024;
export const MAX_RECORDS = 20_000;
const defaults = [0, 1, 2, 3, 5, 8, 9, 10, 15, 20, 30, 60];

function* records(text) {
  if (typeof text !== 'string') throw new TypeError('Expected NDJSON text.');
  if (text.length > MAX_BYTES || new TextEncoder().encode(text).length > MAX_BYTES) {
    throw new Error('Use a sample of at most 2 MiB.');
  }
  let count = 0;
  let line = 0;
  // Scan incrementally so even a file containing only newlines stays small.
  for (let start = 0; start < text.length;) {
    line++;
    const end = text.indexOf('\n', start);
    const raw = text.slice(start, end < 0 ? text.length : end).trim();
    start = end < 0 ? text.length : end + 1;
    if (!raw) continue;
    if (++count > MAX_RECORDS) throw new Error(`Line ${line}: limit the sample to 20,000 records.`);
    let row;
    try {
      row = JSON.parse(raw);
    } catch {
      throw new Error(`Line ${line}: invalid JSON. Put one complete object on each line.`);
    }
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new Error(`Line ${line}: expected one JSON object per line.`);
    }
    yield { row, line };
  }
  if (!count) throw new Error('Provide a nonempty NDJSON sample.');
}

/** Column names are untrusted input. Render them as text in the UI. */
export function inspect(text) {
  const keys = new Set();
  for (const { row, line } of records(text)) {
    for (const key of Object.keys(row)) {
      if (key.trim()) keys.add(key);
      if (keys.size > 256) throw new Error(`Line ${line}: select at most 256 top-level columns.`);
    }
  }
  return [...keys];
}

function label(row, key, field) {
  const value = row[key];
  if (Object.hasOwn(row, key) &&
      (Number.isSafeInteger(value) || (typeof value === 'string' && value.trim()))) {
    return String(value);
  }
  throw new Error(`check the ${field} column. Use a nonblank string or a safe integer.`);
}

function timestamp(value, unit) {
  if (unit === 'iso') {
    // Date.parse alone can silently turn February 30 into a day in March.
    const iso = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
    const match = typeof value === 'string' && iso.exec(value);
    const ms = match && Date.parse(value);
    if (!match || !Number.isFinite(ms) || ms < 0 ||
        new Date(match[1] + 'T00:00:00Z').toISOString().slice(0, 10) !== match[1]) {
      throw new Error('use ISO timestamps from 1970 with an explicit zone, e.g. 2026-01-01T12:34:56.789Z.');
    }
    return ms;
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
  const ms = unit === 'seconds' && typeof value === 'number' ? value * 1000 : value;
  if (!Number.isSafeInteger(value) || value < 0 || !Number.isSafeInteger(ms) || ms > 8640000000000000) {
    throw new Error(`use non-negative integer Unix ${unit} in the time column.`);
  }
  return ms;
}

// Run policies sequentially so the retained ID sets of all trials never coexist.
function replay(events, unique, options) {
  const engine = new LateFrame(options);
  const row = {
    seconds: options.lateness, kept: 0, corrections: 0, tooLate: 0,
    duplicates: 0, conflicts: 0, peakIds: 0,
  };
  let finalized = 0;
  for (const event of events) {
    const { status, updates } = engine.push(event);
    if (status === 'accepted' || status === 'correction') row.kept++;
    if (status === 'correction') row.corrections++;
    if (status === 'too-late') row.tooLate++;
    if (status === 'duplicate') row.duplicates++;
    if (status === 'conflict') row.conflicts++;
    for (const update of updates) {
      if (update.final) finalized += update.count;
    }
    row.peakIds = Math.max(row.peakIds, row.kept - finalized);
  }
  for (const update of engine.finish().updates) finalized += update.count;
  if (finalized !== row.kept) throw new Error('Final window counts disagree with kept clicks.');
  // Globally stable IDs make each kept click distinct, even after eviction.
  return { ...row, missed: unique - row.kept, coverage: row.kept / unique };
}

export function analyze(text, {
  idKey = 'id', timeKey = 'time', partitionKey = 'partition', unit = 'seconds',
  windowSize = 10, disorder = 2, choices = defaults,
} = {}) {
  const fields = [idKey, timeKey];
  if (partitionKey !== '') fields.push(partitionKey);
  if (fields.some(key => typeof key !== 'string' || !key.trim()) || new Set(fields).size !== fields.length) {
    throw new Error('Choose separate columns for ID, time and optional partition.');
  }
  if (!['seconds', 'milliseconds', 'iso'].includes(unit)) throw new Error('Select a valid timestamp unit.');
  if (!Array.isArray(choices) || !choices.length || choices.length > 32) {
    throw new Error('Choose 1 to 32 lateness values.');
  }
  const numeric = [windowSize, disorder, ...choices];
  if (windowSize < 1 || numeric.some(n => !Number.isSafeInteger(n) || n < 0 || n > 2 ** 31 - 1)) {
    throw new Error('Use whole seconds from 0 to 2147483647, with a window of at least 1 second.');
  }

  const ids = new Map();
  const sources = new Set();
  const events = [];
  let ticks = 0;
  for (const { row, line } of records(text)) {
    try {
      const partition = partitionKey === '' ? 'single' : label(row, partitionKey, 'partition');
      sources.add(partition);
      if (sources.size > 64) throw new Error('use at most 64 partitions.');
      const ms = timestamp(row[timeKey], unit);
      const time = Math.floor(ms / 1000);
      if (row.type === 'tick') {
        if (Object.hasOwn(row, idKey)) throw new Error('remove the ID from the tick record.');
        events.push({ partition, time, type: 'tick' });
        ticks++;
        continue;
      }
      const id = label(row, idKey, 'ID');
      const first = ids.get(id);
      if (first && (first.partition !== partition || first.ms !== ms)) {
        throw new Error(`ID from line ${first.line} changed timestamp or partition. Use stable event IDs.`);
      }
      if (!first) ids.set(id, { ms, partition, line });
      events.push({ partition, time, id });
    } catch (error) {
      throw new Error(`Line ${line}: ${error.message}`);
    }
  }
  if (!ids.size) throw new Error('Include at least one click alongside the ticks.');
  const partitions = [...sources];
  const policies = [...new Set(choices)].sort((a, b) => a - b);
  const rows = policies.map(lateness => replay(events, ids.size, { partitions, windowSize, disorder, lateness }));
  return { records: events.length, clicks: events.length - ticks, ticks, unique: ids.size, partitions, rows };
}
