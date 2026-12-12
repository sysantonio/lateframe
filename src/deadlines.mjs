// Min-heap of window transitions. A window has at most one pending transition.
export class Deadlines {
  #heap = [];

  schedule(at, window) {
    const heap = this.#heap;
    let index = heap.length;
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (heap[parent].at <= at) break;
      heap[index] = heap[parent];
      index = parent;
    }
    heap[index] = { at, window };
  }

  takeDue(watermark) {
    const heap = this.#heap;
    if (!heap.length || heap[0].at > watermark) return undefined;
    const { window } = heap[0];
    const last = heap.pop();
    if (heap.length) {
      let index = 0;
      while (2 * index + 1 < heap.length) {
        let child = 2 * index + 1;
        if (child + 1 < heap.length && heap[child + 1].at < heap[child].at) child++;
        if (last.at <= heap[child].at) break;
        heap[index] = heap[child];
        index = child;
      }
      heap[index] = last;
    }
    return window;
  }
}
