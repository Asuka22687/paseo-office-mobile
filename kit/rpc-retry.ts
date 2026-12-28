import { isRepeatable } from "../core/shared/repeat";
import { t } from "../core/shared/words";

/**
 * Plugin RPCs from the phone go through Paseo's relay. When the relay reconnects, a request in
 * flight can lose its answer, and the client then waits its full 30 seconds before failing with
 * "Timeout waiting for message". Reads here are cheap and safe to repeat, so they give up waiting
 * sooner and ask again.
 */

const TRANSPORT_PATTERNS = [
  /^Timeout waiting for message/,
  /^No response to /,
  // Not in an answer of the PC: there a program of it lost its own, as git the one to its server.
  /^(?!Request failed: )[\s\S]*Transport (?:not connected|closed)/,
  /^(?!Request failed: ).*connection (?:lost|closed)/i,
  // Never sent: Paseo was changing to another connection. Never run: the plugin was starting there.
  /^Paseo host is disconnected/,
  /^(?:Request failed: )?Plugin is not available: /,
  // Updated, or ended, before it had answered. What was asked may have been done.
  /^(?:Request failed: )?Plugin (?:stopped|process exited): /,
  /^(?:Request timed out|응답 대기 시간 초과) \(/,
];

/** What Windows reports about a file, as Node and Paseo word it. */
const SYSTEM_ERRORS: [RegExp, string][] = [
  [/^Directory not found: /, t("Folder not found. It may have been moved or deleted.")],
  [/\bENOENT: /, t("File not found. It may have been moved or deleted.")],
  [/\b(?:EBUSY|EPERM|EACCES): /, t("Access denied. You lack permission or another app is using it.")],
  [/\bENOSPC: /, t("Not enough disk space.")],
  [/\b(?:UNKNOWN|EIO|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH): /, t("Couldn't read the file. Check the connection between your PC and server.")],
];

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

/** True when the request or its answer was lost on the way, not refused by the PC. */
export function isTransportError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code, message = messageOf(error);
  if (isRepeatable(/Plugin RPC timed out: (\S+)/.exec(message)?.[1] ?? "")) return true;
  return code === "DAEMON_REQUEST_TIMEOUT" || code === "DAEMON_CONNECTION_LOST" || TRANSPORT_PATTERNS.some((pattern) => pattern.test(message));
}

/** The message to show, in the language of the app for connection problems. */
export function friendlyError(error: unknown): string {
  const message = messageOf(error);
  // Paseo stops waiting for the plugin after 30 seconds. The PC may still be at it, and the connection is fine, also where the request may be asked again.
  if (/^(?:Request failed: )?Plugin RPC timed out: /.test(message)) return t("Taking over 30s on the PC. It may still be running, so check back shortly.");
  if (isTransportError(error)) return t("Can't reach the PC. Check your internet connection and that the PC is on.");
  // The app has the plugin of the PC it is at, and another one may have an older one.
  if (/\bUnknown RPC method: |^Request failed: Plugin \S+ does not contribute RPC /.test(message)) return t("Paseo Office on that PC is out of date. Update it there and try again.");
  const system = SYSTEM_ERRORS.find(([pattern]) => pattern.test(message));
  if (system) return system[1];
  return message.replace(/^Request failed:\s*([\s\S]+?)\s+requestType=plugin\.rpc\.invoke\.request code=handler_error\s*$/, "$1");
}

/** What became of a query, as `Rows` takes it. */
export const askedBy = ({ error, refetch }: { error: unknown; refetch(): Promise<unknown> }) => ({ problem: !!error && friendlyError(error), retry: () => void refetch(), again: () => refetch() });

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface RetryOptions {
  /** Total tries, the first included. */
  attempts?: number;
  /** Stop waiting for one try after this long; 0 leaves it to Paseo's own 30 seconds. */
  timeoutMs?: number;
  /** Pause before each retry, growing per try up to `longestMs`. */
  backoffMs?: number;
  longestMs?: number;
  /** Checked before each retry; false gives up quietly with the last error. */
  shouldContinue?: () => boolean;
}

/** Runs `request`, asking again when the connection lost it. Errors from the PC are not retried. */
export async function withRetry<T>(request: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const { attempts = 3, timeoutMs = 0, backoffMs = 800, longestMs = Infinity, shouldContinue } = options;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = () => new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(t("Request timed out ({0}ms)", timeoutMs))), timeoutMs);
  });
  for (let attempt = 1; ; attempt++) {
    try {
      return await (timeoutMs > 0 ? Promise.race([request(), late()]) : request());
    } catch (error) {
      if (attempt >= attempts || !isTransportError(error)) throw error;
      await wait(Math.min(backoffMs * attempt, longestMs));
      if (shouldContinue && !shouldContinue()) throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}
