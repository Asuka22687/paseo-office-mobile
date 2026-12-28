import type { projectRpc } from "../../shared/folders";
import { paseo } from "../paseo";
import { hostPath, WINDOWS } from "../paths";
import type { Handler } from "../reads";
import { t } from "../../shared/words";

// SUNSET 0.22.5: Remove this entire file and projectRpc. The UI calls Paseo directly (features/folders/client/open-project.ts).
/** Registers a folder as a project by Paseo's own command line, as its plugins could not before that version. It makes no workspace. */
export const addProject: Handler<typeof projectRpc> = async ({ path }) => {
  const target = hostPath(path);
  // cmd.exe would put the variable's value in the path and register some other folder.
  if (WINDOWS && [...target.matchAll(/%(?=([^%]+)%)/g)].some(([, variable]) => process.env[variable] !== undefined)) throw Error(t("Folder name contains a Windows variable (%name%) and can't be opened."));
  const { code, out, err } = await paseo(["project", "create", target, "--json"]);
  let answer: { projectId?: string; name?: string; error?: { message?: string } } | undefined;
  try { answer = JSON.parse(out || err); } catch { /* Reported below. */ }
  if (code === 0 && answer?.projectId) return { id: answer.projectId, name: answer.name ?? "" };
  const reason = answer?.error?.message ?? err.trim();
  throw Error(/Directory not found/.test(reason) ? t("Folder not found. It may have been moved or deleted.") : t("Couldn't register project in Paseo. {0}", reason.slice(0, 300)));
};
