import { Helper } from "./helper";

/** Watches, during a session, whether Windows lets clicks and keys through. TailRemote itself is not told when it does not. */
export class Front {
  /** "secure" for the lock screen and admin prompts, or "program" and the name of the one in front. */
  blocked?: string;
  private readonly helper = new Helper("front", line => { this.blocked = line === "free" ? undefined : line?.slice(0, 100); });
  /** Without it everything else still works. */
  set(on: boolean) { return this.helper.set(on).catch(() => {}); }
}
