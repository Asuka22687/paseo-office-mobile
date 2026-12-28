/** A sheet shares in-flight reads, then retains only a loaded marker per chunk. The first chunk comes with the sheet. */
export class RowChunks {
  private readonly chunks = new Map<number, true | Promise<boolean>>([[0, true]]);

  constructor(private readonly size: number, private readonly parallel: number) {}

  /** With `needed`, the chunks it says no to do not count, as those without a row that shows. */
  has(first: number, end: number, needed?: (chunk: number) => boolean) {
    for (let i = Math.floor(first / this.size); i * this.size < end; i++) {
      if (this.chunks.get(i) !== true && needed?.(i) !== false) return false;
    }
    return true;
  }

  // Viewport, preload and copy operations share the same sheet budget.
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  private async loadChunk(index: number, load: (index: number) => Promise<void>) {
    if (this.active < this.parallel) this.active++;
    else await new Promise<void>(resolve => this.waiting.push(resolve));
    try {
      await load(index);
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }

  private read(index: number, load: (chunk: number) => Promise<void>) {
    const known = this.chunks.get(index);
    if (known) return known;
    const request = this.loadChunk(index, load).then(() => {
      this.chunks.set(index, true);
      return true;
    }, error => {
      this.chunks.delete(index);
      throw error;
    });
    this.chunks.set(index, request);
    return request;
  }

  // A tall copy/clear selection can span hundreds of requests. Stop scheduling
  // the rest on failure and never let the caller operate on a partial range.
  async ensure(first: number, end: number, load: (chunk: number) => Promise<void>, needed?: (chunk: number) => boolean) {
    if (first >= end || this.has(first, end, needed)) return true;
    let next = Math.floor(first / this.size);
    const limit = Math.ceil(end / this.size);
    const worker = async () => {
      while (next < limit) {
        const chunk = next++, read = needed?.(chunk) === false || this.read(chunk, load);
        if (read !== true) await read;
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(this.parallel, limit - next) }, worker));
      return true;
    } catch {
      next = limit;
      return false;
    }
  }
}
