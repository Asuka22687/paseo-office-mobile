import { type ChildProcess, spawn } from "node:child_process";
import { windowsTool } from "../../../core/server/compiler";
import { starting } from "../../../core/server/program";

/** A small program of this feature's workers that runs for as long as something is on, says lines, and ends with its input: also if this one dies. */
export class Helper {
  private child?: ChildProcess;
  private wanted = false;
  constructor(private readonly name: string, private readonly heard: (line?: string) => void = () => {}, private readonly needs: string[] = []) {}
  get on() { return !!this.child; }
  /** Settles with its first line. */
  async set(on: boolean) {
    this.wanted = on;
    if (!on) { this.child?.kill(); this.child = undefined; this.heard(); }
    if (!on || this.child) return;
    const file = await windowsTool("remote/" + this.name, this.needs);
    await starting(() => new Promise<void>((resolve, reject) => {
      // The first use compiles it. By then it may not be wanted any more, and nobody could end it again.
      if (!this.wanted || this.child) return resolve();
      const child = this.child = spawn(file, [], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
      const gone = (error: unknown) => { if (this.child === child) { this.child = undefined; this.heard(); } reject(error); };
      let rest = "";
      child.stdin.on("error", () => {});
      child.once("error", gone).once("exit", () => gone(Error(this.name + " ended")));
      child.stdout.setEncoding("utf8").on("data", (part: string) => {
        const lines = (rest + part).split(/\r?\n/);
        rest = lines.pop()!;
        for (const line of lines) if (this.child === child) this.heard(line);
        if (lines.length) resolve();
      });
    }));
  }
}
