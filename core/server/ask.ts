import { execFile, type ExecFileException } from "node:child_process";
import { starting } from "./program";

/** What a program of Windows says. It never fails: `error` tells of a refused start, a failure and a timeout. */
export const run = (file: string, args: string[], timeout: number) => starting(() => new Promise<{ error?: ExecFileException | null; out: string }>(done => {
  execFile(file, args, { windowsHide: true, timeout, encoding: "utf8" }, (error, out) => done({ error, out }));
}), timeout).catch((error: ExecFileException) => ({ error, out: "" }));

/** The same for the notes of the settings screen. A busy PC that gives no answer in time, or lets nothing start, says nothing about what is installed. */
export async function ask(file: string, ...args: string[]) {
  const { error, out } = await run(file, args, 5000);
  if (error?.killed || error?.code as unknown === "EPERM") throw Error("late");
  return error ? "" : out;
}
