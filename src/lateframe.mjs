import { Deadlines } from './deadlines.mjs';

function integer(name, value, min = 0) {
  if (!Number.isSafeInteger(value) || value < min) {
    throw new RangeError(`${name} must be a safe integer >= ${min}`);
  }
  return value;
}

function validName(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function row({ start, end, ids, version }, final = false) {
  return { start, end, count: ids.size, version, final };
}

function byStart(a, b) {
  return a.start - b.start;
}

/** Tumbling click counts. Input timestamps and configuration are integer seconds. */
export class LateFrame {
  #width;
  #disorder;
  #lateness;
  #clocks;
  #watermark = null;
  #windows = new Map();
  #seen = new Map();
  #deadlines = new Deadlines();
  #finished = false;

  constructor({ partitions = ['A', 'B'], windowSize = 10, disorder = 2, lateness = 8 } = {}) {
    if (!Array.isArray(partitions) || !partitions.length ||
        new Set(partitions).size !== partitions.length || !Array.from(partitions).every(validName)) {
      throw new TypeError('partitions must be a non-empty array of distinct non-blank strings');
    }
    this.#clocks = new Map(partitions.map(key => [key, null]));
    this.#width = integer('windowSize', windowSize, 1);
    this.#disorder = integer('disorder', disorder);
    this.#lateness = integer('lateness', lateness);
    integer('windowSize + lateness', this.#width + this.#lateness);
  }

  push(event) {
    if (this.#finished) throw new Error('cannot push after finish');
    if (!event || typeof event !== 'object') throw new TypeError('expected an event object');
    const { id, partition, time, type = 'click' } = event;
    if (!this.#clocks.has(partition)) throw new RangeError('unknown partition');
    integer('time', time);
    if (type === 'tick') {
      if (id !== undefined) throw new TypeError('a tick cannot have an id');
      this.#advance(partition, time);
      return this.#result('tick', this.#drain(this.#watermark));
    }
    if (type !== 'click' || !validName(id)) {
      throw new TypeError('expected a click with a non-blank string id or a tick');
    }

    // Admission uses the previous frontier. Rejections never move a source clock.
    const start = time - (time % this.#width);
    const end = start + this.#width;
    const deadline = integer('window deadline', end + this.#lateness);
    if (this.#watermark !== null && this.#watermark >= deadline) {
      return this.#result('too-late');
    }

    const old = this.#seen.get(id);
    if (old) {
      return this.#result(old.time === time && old.partition === partition ? 'duplicate' : 'conflict');
    }

    const late = this.#watermark !== null && this.#watermark >= end;
    let window = this.#windows.get(start);
    if (!window) {
      window = { start, end, ids: new Set(), version: 0 };
      this.#windows.set(start, window);
      this.#deadlines.schedule(late ? deadline : end, window);
    }
    window.ids.add(id);
    this.#seen.set(id, { partition, time });

    this.#advance(partition, time);
    const updates = this.#drain(this.#watermark);
    // A late click cannot advance the minimum clock. Its window is still retained.
    if (late) {
      window.version++;
      updates.push(row(window));
    }
    return this.#result(late ? 'correction' : 'accepted', updates);
  }

  finish() {
    this.#finished = true;
    this.#watermark = null;
    return this.#result('finished', this.#drain(Infinity));
  }

  snapshot() {
    return {
      watermark: this.#watermark,
      partitions: Object.fromEntries(this.#clocks),
      windows: Array.from(this.#windows.values(), window => row(window)).sort(byStart),
      retainedIds: this.#seen.size,
      finished: this.#finished,
    };
  }

  #advance(partition, time) {
    const next = Math.max(0, time - this.#disorder);
    const current = this.#clocks.get(partition);
    if (current !== null && current >= next) return;
    this.#clocks.set(partition, next);
    let min = Infinity;
    for (const clock of this.#clocks.values()) {
      if (clock === null) return;
      min = Math.min(min, clock);
    }
    this.#watermark = min;
  }

  #drain(watermark) {
    const updates = [];
    if (watermark === null) return updates;
    let window;
    while ((window = this.#deadlines.takeDue(watermark))) {
      const deadline = window.end + this.#lateness;
      const final = watermark >= deadline;
      window.version++;
      updates.push(row(window, final));
      if (final) {
        for (const id of window.ids) this.#seen.delete(id);
        this.#windows.delete(window.start);
      } else {
        this.#deadlines.schedule(deadline, window);
      }
    }
    return updates.sort(byStart);
  }

  #result(status, updates = []) {
    return { status, updates, watermark: this.#watermark };
  }
}
