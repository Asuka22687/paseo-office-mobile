import { thumbBatchSize } from "../../../core/shared/folders";
import { isTransportError, withRetry } from "../../../kit/rpc-retry";

/** Two at a time, so that neither the way to the PC nor one slow file holds up all the others. */
const AT_ONCE = 2;

// Coalesce mounted cells for one relay round-trip. A fast scroll drops queued offscreen work.
export function photoLoader(read: (input: { paths: string[] }) => Promise<(string | null)[]>) {
  type Job = { path: string; signal: AbortSignal; done(value: string | null): void };
  let queue: Job[] = [], running = 0;
  async function drain() {
    for (;;) {
      queue = queue.filter(job => !job.signal.aborted || job.done(null));
      const batch = queue.splice(0, thumbBatchSize);
      if (!batch.length) break;
      const paths = batch.map(job => job.path), result = await withRetry(() => read({ paths })).catch(error => isTransportError(error) ? null : []);
      if (result) batch.forEach((job, index) => job.done(result[index] ?? null));
      else {
        // The cells still on screen get their pictures when the connection is back.
        queue.unshift(...batch);
        await new Promise(next => setTimeout(next, 2_000));
      }
    }
    running--;
  }
  return (path: string, signal: AbortSignal) => new Promise<string | null>(done => {
    queue.push({ path, signal, done });
    if (running >= AT_ONCE) return;
    running++;
    setTimeout(() => void drain(), 60);
  });
}
