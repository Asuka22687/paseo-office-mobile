import { freemem } from "node:os";
import { t } from "../shared/words";

export const MIB = 1024 * 1024;
export const lowMemory = () => freemem() < 3 * 1024 * MIB;

export const CANCELLED = () => t("Task canceled.");

interface Waiting {
  lane?: string;
  start(): void;
  reject(error: Error): void;
}

/** Re-evaluate available slots on each enqueue/completion. An Office lane
 * has one writer. Busy lanes do not block unrelated work at the head. */
export class WorkQueue {
  private readonly waiting: Waiting[] = [];
  private readonly busy = new Set<string>();
  private active = 0;
  private closed = false;

  constructor(private readonly slots: () => number, private readonly capacity: number) {}

  get running() { return this.active; }

  run<T>(task: () => Promise<T>, lane?: string, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(new Error(CANCELLED()));
    if (this.closed) return Promise.reject(new Error(t("Paseo Office is restarting. Try again shortly.")));
    if (this.waiting.length >= this.capacity) return Promise.reject(new Error(t("Too many tasks queued. Try again shortly.")));
    return new Promise<T>((resolve, reject) => {
      const cancel = () => {
        const index = this.waiting.indexOf(job);
        if (index < 0) return;
        this.waiting.splice(index, 1);
        reject(new Error(CANCELLED()));
      };
      const detach = () => signal?.removeEventListener("abort", cancel);
      const job: Waiting = {
        lane,
        reject(error) { detach(); reject(error); },
        start: async () => {
          detach();
          this.active++;
          if (lane) this.busy.add(lane);
          try { resolve(await task()); }
          catch (error) { reject(error); }
          finally {
            this.active--;
            if (lane) this.busy.delete(lane);
            this.drain();
          }
        },
      };
      this.waiting.push(job);
      signal?.addEventListener("abort", cancel, { once: true });
      this.drain();
    });
  }

  private drain() {
    while (this.waiting.length && this.active < this.slots()) {
      const next = this.waiting.findIndex(job => !job.lane || !this.busy.has(job.lane));
      if (next < 0) return;
      this.waiting.splice(next, 1)[0].start();
    }
  }

  cancelPending() {
    for (const job of this.waiting.splice(0)) job.reject(new Error(t("Queued task was canceled.")));
  }

  close() {
    this.closed = true;
    this.cancelPending();
  }
}

// Keep a single CAD/large workbook import. Existing operations finish
// normally when available memory drops. Only new launches are throttled.
const heavy = new WorkQueue(() => 1, 64);
let current = "";
/** Whether a big import is going on, for the queues of others to leave it room. */
export const importing = () => heavy.running > 0;
/** The file being imported now, so a waiting viewer can say what it is waiting for. */
export const heavyName = () => current;
export const runHeavy = <T>(run: () => Promise<T>, name = "", signal?: AbortSignal) =>
  heavy.run(() => { current = name; return run(); }, undefined, signal);
export const officeJobs = new WorkQueue(() => heavy.running || lowMemory() ? 1 : 2, 16);

export function closeWorkQueues() {
  heavy.close();
  officeJobs.close();
}
