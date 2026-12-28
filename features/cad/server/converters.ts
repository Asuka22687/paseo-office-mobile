import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { createInterface, type Interface } from "node:readline";
import type { ViewerKind } from "../../../core/shared/viewers";
import { CANCELLED, lowMemory, runHeavy } from "../../../core/server/memory";
import { starting } from "../../../core/server/program";
import { killTree, workerPath } from "../../../core/server/workers";
import { language, t } from "../../../core/shared/words";

// What converts a drawing or a model is a program of its own (workers/run.cjs). That keeps the plugin responsive, and
// gives the memory back in the end. Starting one, and FreeCAD or LibreDWG in it, takes longer than most files do,
// so it stays for the next one a while, and can be started before there is a file.

const PROGRAMS: Record<ViewerKind, string> = { step: "cad/step-convert.cjs", dwg: "cad/dwg-convert.cjs" };
const REST_MS = 3 * 60_000, LIMIT_MS = 5 * 60_000;

interface Program { child: ChildProcessWithoutNullStreams; answers: Interface; errors: string }
const waiting = new Map<ViewerKind, Program & { rest: NodeJS.Timeout }>();

const begin = (kind: ViewerKind) => starting((): Program => {
  // Not in the plugin's own folder: Paseo could not delete that after an update.
  const child = spawn(process.execPath, [workerPath(PROGRAMS[kind]), "--wait"], {
    // Paseo's daemon is Electron; this makes the same program run as plain Node.
    cwd: tmpdir(), env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", PASEO_OFFICE_LANGUAGE: language() }, windowsHide: true, stdio: "pipe",
  });
  const program: Program = { child, answers: createInterface({ input: child.stdout }), errors: "" };
  child.stderr.on("data", text => { program.errors = (program.errors + text).slice(-2000); });
  child.stdin.on("error", () => {});
  child.on("error", () => {}).on("close", () => { if (waiting.get(kind)?.child === child) take(kind); });
  return program;
});
/** One that waits does not keep the plugin from ending, and ends with it. */
const hold = ({ child }: Program, on: boolean) => { for (const part of [child, child.stdin, child.stdout, child.stderr] as Socket[]) if (on) part.ref(); else part.unref(); };
function take(kind: ViewerKind): Program | undefined {
  const program = waiting.get(kind);
  if (!program) return;
  clearTimeout(program.rest);
  waiting.delete(kind);
  hold(program, true);
  if (program.child.exitCode === null) return program;
}
function keep(kind: ViewerKind, program: Program) {
  if (waiting.has(kind) || lowMemory()) return program.child.stdin.end();
  const rest = setTimeout(() => take(kind)?.child.stdin.end(), REST_MS) as unknown as NodeJS.Timeout;
  rest.unref();
  waiting.set(kind, Object.assign(program, { rest }));
  hold(program, false);
}

/** Has a converter running for a file that is likely to be opened. */
export async function readyConverter(kind: ViewerKind) {
  waiting.get(kind)?.rest.refresh();
  if (!waiting.has(kind) && !lowMemory()) keep(kind, await begin(kind));
}

/** Converts `input` into `outDir`, one file at a time. `onStart` tells when it is this one's turn. */
export function runConverter(kind: ViewerKind, input: string, outDir: string, onStart: () => void, signal: AbortSignal) {
  return runHeavy(async () => {
    onStart();
    const program = take(kind) ?? await begin(kind), { child, answers } = program;
    program.errors = "";
    if (signal.aborted) { child.stdin.end(); throw new Error(CANCELLED()); }
    await new Promise<void>((resolve, reject) => {
      let failure = "";
      const stop = () => killTree(child);
      const timer = setTimeout(() => { failure = t("Conversion timed out. The file is too large or complex."); stop(); }, LIMIT_MS);
      const settle = (error?: string) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", stop);
        answers.off("line", heard);
        child.off("close", ended);
        if (signal.aborted) reject(new Error(CANCELLED()));
        else if (error) reject(new Error(error));
        else resolve();
      };
      const ended = () => settle(failure || (/out of memory/i.test(program.errors) ? t("File is too large to convert. Not enough memory.") : "") || t("Converter failed: {0}", (program.errors.trim() || t("No output")).slice(0, 300)));
      const heard = (line: string) => {
        let answer: { ok?: boolean; error?: string; last?: boolean } | null;
        try { answer = JSON.parse(line); } catch { return; }
        if (!answer?.ok && !answer?.error) return;
        // Whoever stopped it waits for it to be gone.
        if (signal.aborted) return;
        settle(answer.error);
        if (answer.last) child.stdin.end();
        else keep(kind, program);
      };
      answers.on("line", heard);
      child.on("close", ended);
      signal.addEventListener("abort", stop, { once: true });
      child.stdin.write(JSON.stringify([input, outDir]) + "\n");
    });
  }, input.split(/[\\/]/).at(-1), signal);
}
