import { useRpc } from "../host/client";
import { jobRpc } from "../core/shared/folders";
import { withRetry } from "./rpc-retry";

/** Waits for a file job on the PC, which answers as soon as it is over and else after a second. Short requests survive a relay that drops long ones, and the work goes on while the phone is away. */
export function useFileJob() {
  const read = useRpc(jobRpc);
  return async (id: string, onProgress?: (percent: number | null) => void) => {
    for (;;) {
      const { result, percent } = await withRetry(() => read({ id }), { attempts: 300, timeoutMs: 15_000, longestMs: 5000 });
      if (result !== null) return result;
      onProgress?.(percent);
    }
  };
}
