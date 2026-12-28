import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { lowMemory, WorkQueue } from "../../../core/server/memory";
import { starting } from "../../../core/server/program";
import { workerPath } from "../../../core/server/workers";
import { UNSURE } from "../shared";
import { t } from "../../../core/shared/words";

/**
 * One PowerShell process, started on first use, that holds a COM connection to Outlook and runs
 * workers/outlook-bridge.ps1. Starting PowerShell and attaching to Outlook takes two to five seconds and it needs some
 * 85 MB, so it stays up between requests, also while a long message is read, and ends after a quiet spell.
 */
const IDLE_MS = 600_000, IDLE_LOW_MEMORY_MS = 30_000;
const requests = new WorkQueue(() => 1, 24);
/** What a phone that has given up must not find done later. For the rest it asks again, and gets what was read meanwhile. */
const CHANGES = ["send", "arrange", "save", "sync"];
/** Of those, what must not be done a second time in good faith. A file is only saved beside the one before. */
const ONCE = ["send", "arrange"];
const lost = (op: string) => ONCE.includes(op) ? t("Lost connection to Outlook, so {0}. Check your mailbox before trying again.", t(UNSURE)) : t("Lost connection to Outlook. Try again.");
const silent = (op: string) => ONCE.includes(op) ? t("Outlook isn't responding, so {0}. Check if an Outlook dialog is open on the PC.", t(UNSURE)) : t("Outlook isn't responding. Check if an Outlook dialog is open on the PC.");

interface Waiter {
  id: number;
  op: string;
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

let child: ChildProcessWithoutNullStreams | null = null;
let nextId = 0;
let current: Waiter | undefined;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

const running = (proc: ChildProcessWithoutNullStreams) => proc.exitCode === null && !proc.killed;

function onLine(line: string) {
  let reply: { id?: number; result?: unknown; error?: string; hresult?: number } | null;
  try {
    reply = JSON.parse(line);
  } catch {
    console.error(t("[mail] Invalid Outlook response format"));
    return;
  }
  const waiter = current;
  if (!waiter || reply?.id !== waiter.id) return;
  current = undefined;
  clearTimeout(waiter.timer);
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { if (!current) stopOutlook(); }, lowMemory() ? IDLE_LOW_MEMORY_MS : IDLE_MS);
  if (typeof reply.error === "string") waiter.reject(new Error(reply.error === "DISCONNECTED" ? lost(waiter.op) : translate(reply.error, reply.hresult)));
  else if ("result" in reply) waiter.resolve(reply.result);
  else waiter.reject(new Error(lost(waiter.op)));
}

function start(): ChildProcessWithoutNullStreams {
  const proc = spawn(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", workerPath("mail/outlook-bridge.ps1")],
    { windowsHide: true, stdio: "pipe" },
  );
  proc.stdout.setEncoding("utf8");
  // Each process owns its decoder. Late output/close from an old connection
  // must never reject pending requests on a replacement connection.
  const lines = createInterface({ input: proc.stdout, crlfDelay: Infinity });
  lines.on("line", line => { if (child === proc && line.trim()) onLine(line); });
  const disconnect = (why: string, message?: string) => { if (child === proc) { console.error(t("[mail] Outlook disconnected:"), why); stopOutlook(message); } };
  proc.stderr.on("data", () => console.error(t("[mail] Received Outlook bridge diagnostic message")));
  proc.on("close", code => disconnect(t("code {0}", code)));
  proc.on("error", error => disconnect(error.message, t("Couldn't start the Outlook bridge: {0}", error.message)));
  for (const pipe of [proc.stdin, proc.stderr, lines]) pipe.on("error", (error: Error) => disconnect(error.message));
  return proc;
}

/** Ends the bridge process and what waits for it. Outlook itself keeps running. */
export function stopOutlook(message?: string) {
  clearTimeout(idleTimer);
  const proc = child, waiter = current;
  child = null;
  current = undefined;
  requests.cancelPending();
  clearTimeout(waiter?.timer);
  waiter?.reject(new Error(message ?? lost(waiter.op)));
  if (!proc) return;
  proc.stdin.end();
  // Normally it ends when its input closes; a stuck call is ended by force.
  if (!running(proc)) return;
  const kill = setTimeout(() => { if (running(proc)) proc.kill(); }, 3000);
  proc.once("close", () => clearTimeout(kill));
}

/** Runs one bridge operation. Requests run one at a time inside the bridge, in order. `askedAt` is when the phone began to wait. */
export function outlook<T>(op: string, args: Record<string, unknown> = {}, timeoutMs = 60_000, askedAt = Date.now()): Promise<T> {
  if (process.platform !== "win32") return Promise.reject(new Error(t("Mail only works with Outlook on a Windows PC.")));
  return requests.run(() => starting(() => {
    if (CHANGES.includes(op) && Date.now() - askedAt >= 25_000) throw new Error(t("Outlook is busy, so this didn't start. Try again."));
    const id = ++nextId, proc = child ??= start();
    clearTimeout(idleTimer);
    return new Promise<T>((resolve, reject) => {
      // The response clock starts only once this request owns the bridge.
      const timer = setTimeout(() => {
        if (current?.id !== id || child !== proc) return;
        stopOutlook(silent(op));
        if (running(proc)) proc.kill();
      }, timeoutMs);
      current = { id, op, resolve: resolve as (value: unknown) => void, reject, timer };
      proc.stdin.write(JSON.stringify({ id, op, args }) + "\n", "utf8");
    });
  }));
}

const MESSAGES = (): Record<string, string> => ({
  NO_SESSION: t("Outlook isn't responding. Close any open Outlook dialog on the PC and try again."),
  POLICY_REQUIRED: t("Choose a sensitivity label before sending."),
  POLICY_LOCKED: t("Keep the original protection policy. Choose 'Keep original label'."),
  POLICY_FAILED: t("Couldn't apply the sensitivity label, so sending stopped. Check company policy."),
  NO_RECIPIENTS: t("Enter a recipient."),
  NO_QUOTE: t("Couldn't load the original email, so it wasn't sent. Try again or reply in Outlook on the PC."),
});

function translate(message: string, hresult?: number): string {
  const [, names] = message.split("UNRESOLVED:");
  if (names) return t("Couldn't find recipients in address book: {0}. Enter the exact email address.", names);
  const [, typed, found] = /^GUESSED:([^=]*)=([\s\S]*)$/.exec(message) ?? [];
  if (found) return t("Not sent. '{0}' matched {1} in the address book. Pick from suggestions or enter this address.", typed, found);
  // REGDB_E_CLASSNOTREG: no classic Outlook installed.
  if (hresult === -2147221164) return t("Classic Outlook isn't installed on this PC. Mail requires classic Outlook.");
  return MESSAGES()[message] ?? (message.trim() || t("Outlook operation failed."));
}
