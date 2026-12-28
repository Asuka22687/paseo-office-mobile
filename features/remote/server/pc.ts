// What a remote session does to the PC itself. Nothing here depends on the engine that shows the screen.
import { Helper } from "./helper";
import { run } from "../../../core/server/ask";
import { approvedHere, local, prepareService, program, serviceRuns, version } from "./host";
import { t } from "../../../core/shared/words";

let known: { runs: Promise<boolean>; at: number } | undefined;
/** Asked every few seconds during a session, and hardly ever changes. */
export function approved() {
  if (!known || Date.now() - known.at > 30_000) known = { runs: serviceRuns(), at: Date.now() };
  return known.runs;
}
/**
 * Installs TailRemote as a service. Windows asks on the PC's screen, so this takes as long as someone there needs.
 * That copy has its own version, which `renew` looks after. TailRemote: windows/installer/InstallerWorker.cpp `L"--setup"` `L"/VERYSILENT"` `L"--remote-unlock"`
 */
export async function approve() {
  const undo = await prepareService();
  try {
    // Windows gives up on its question after two minutes, and the setup itself takes up to two more.
    const { error } = await run(program(), ["--setup", "/VERYSILENT", "--remote-unlock"], 300_000), code = error?.code;
    if (!error) return;
    if (!await serviceRuns()) undo();
    throw Error(code === 1 ? t("Not approved. Select Yes in the admin prompt on your PC.") : t("Approved, but installation failed (code {0}). Check if security software is blocking it.", code));
  } finally { known = undefined; }
}

type Told = { ok?: boolean; connections: number; update: { current: string; state: string; available?: string; error?: string } };
let gaveUp = false;
/** The last try failed. Another one comes with the next start of the plugin: each stops the service for a moment. */
export const behind = () => gaveUp;
/**
 * Brings the approved service to the version of this plugin and says from where to where. Its own updater does it as from its window: it has the rights already, so
 * nobody is asked at the PC, and takes only what its maker has signed. The service starts anew, so not while anybody watches, in whichever app. When its maker has gone on
 * to a version that this plugin does not know yet, it stays as it is until the plugin does.
 * TailRemote: windows/host/HostRoutes.cpp `Post("/api/update/check"` `boolean("manual"` `.set("ok", check.ok)` `Post("/api/update/install"` `.set("connections"` `out.set("current"` `stateStr = "error"` `out.set("available"`
 */
export async function renew() {
  if (gaveUp || !await approvedHere()) return;
  const wanted = version(), look = () => local<Told>("GET", "/api/status"), { connections, update: { current } } = await look();
  if (connections || current === wanted) return;
  const { ok, update } = await local<Told>("POST", "/api/update/check", { manual: false }, 40_000);
  if (!ok || update.available !== wanted) return;
  await local("POST", "/api/update/install", {});
  try {
    for (const end = Date.now() + 240_000; Date.now() < end;) {
      await new Promise(done => setTimeout(done, 500));
      // It is away while it is exchanged.
      const { update } = await look().catch(() => ({ update: undefined }));
      if (update?.current === wanted) return `${current} → ${wanted}`;
      if (update?.state === "error") throw Error(update.error);
    }
    throw Error(t("Didn't restart"));
  } catch (error) { gaveUp = true; throw error; }
}

/**
 * `/g` lets Windows sign the last user in again and lock the screen, where its sign-in options allow that. Paseo is then back
 * without anyone at the PC. Only the service can show and unlock such a screen, so without it the PC restarts as usual.
 */
export async function power(action: "lock" | "restart") {
  const { error } = action === "lock" ? await run("rundll32.exe", ["user32.dll,LockWorkStation"], 5000) : await run("shutdown.exe", [await approved() ? "/g" : "/r", "/t", "3"], 5000);
  if (error) throw Error(action === "lock" ? t("Couldn't lock the PC.") : t("Couldn't restart the PC."));
}

/** Covers the monitors for whoever sits at the PC. The screen comes back with the program's end. */
export class Curtain {
  private readonly helper = new Helper("curtain", undefined, ["System.Windows.Forms.dll", "System.Drawing.dll"]);
  get on() { return this.helper.on; }
  set(on: boolean) { return this.helper.set(on).catch(() => { throw Error(t("Couldn't turn on black screen.")); }); }
}
