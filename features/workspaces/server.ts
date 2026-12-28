import type { PluginHandlerContext } from "../../host/server";
import type { ServerFeature } from "../../core/server/features";
import { paseo as command } from "../../core/server/paseo";
import { paseoHome } from "../../core/server/paths";
import { eraseRpc, removeProjectRpc } from "./shared";
import { t } from "../../core/shared/words";

// SUNSET 0.22.5: Remove this entire file. The UI calls Paseo directly (client/paseo.ts). Once core/server/files/project.ts is also removed, core/server/paseo.ts is unused.
// Deletes conversations and takes projects out of the list by Paseo's own command line, as its plugins could not before that version.

const home = () => ["--home", paseoHome()];
/** Paseo gives up on an answer after 30 seconds. One conversation takes up to ten of them on a busy PC, as each needs a program of its own. */
const ANSWER_MS = 20_000;

/** For an older screen, which does not say which they are. What has no project is not among them: Paseo does not tell plugins of that. */
async function agentsOf(paseo: PluginHandlerContext["paseo"], workspaceId: string) {
  const ids: string[] = [];
  for (let cursor: string | undefined, more = true; more;) {
    const { entries, pageInfo } = await paseo.agents.list({ filter: { includeArchived: true, workspaceId }, page: { limit: 200, ...cursor && { cursor } } });
    // Looked at once more, as they are deleted for good: what belongs to another workspace is not to be touched.
    ids.push(...entries.flatMap(({ agent }) => agent.workspaceId === workspaceId && /^[\w-]+$/.test(agent.id) ? [agent.id] : []));
    cursor = pageInfo.nextCursor ?? undefined;
    more = !!cursor;
  }
  return ids;
}

export const workspaces: ServerFeature = {
  id: "workspaces",
  register({ paseo: server }) {
    /**
     * Paseo archives what is in the project and deletes no folder but those of worktrees, which it made itself. Without `force` it stops where
     * something would be lost.
     */
    server.handle(removeProjectRpc, async ({ id, force }) => {
      const { code, out, err } = await command(["project", "delete", id, "--json", ...force ? ["--force"] : [], ...home()]);
      if (code === 0) return { warnings: [] };
      if (code === null) throw Error(t("Taking longer than expected. If it's still listed later, try again."));
      let refusal: { message?: string; details?: { blocked?: { warnings?: { code?: string; message?: string; params?: Record<string, unknown> }[] }[] } } | undefined;
      try { refusal = JSON.parse(err || out).error; } catch { /* Reported below. */ }
      const warnings = (refusal?.details?.blocked ?? []).flatMap(({ warnings = [] }) => warnings).map(({ code, message, params }) => ({ code, message: message || code || t("Some items will be deleted"), params }));
      if (warnings.length) return { warnings };
      throw Error(t("Paseo couldn't remove the project. {0}", (refusal?.message ?? err.trim()).slice(0, 300)));
    });
    server.handle(eraseRpc, async ({ id, agents }, { paseo }) => {
      const began = Date.now(), all = agents ?? await agentsOf(paseo, id);
      // First what the PC may refuse: until then nothing is lost.
      const { archivedAt, error } = await paseo.workspaces.ref(id).archive({ force: true });
      if (!archivedAt) throw Error(error || t("The PC didn't archive it"));
      let left = 0, timer: NodeJS.Timeout | undefined;
      const deleted = (async () => {
        for (const agent of all) {
          const { code, err } = await command(["delete", agent, ...home()], 60_000).catch(error => ({ code: 1, err: String(error) }));
          if (code !== 0) { left++; console.warn(`[paseo-office] the conversation ${agent} was not deleted: ${err.trim()}`); }
        }
      })();
      // The workspace is gone by now. What is still to be deleted goes on here.
      await Promise.race([deleted, new Promise(late => { timer = setTimeout(late, ANSWER_MS - (Date.now() - began)); })]);
      clearTimeout(timer);
      return { left };
    });
  },
};
