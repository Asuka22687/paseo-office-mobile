import { useMutation } from "@tanstack/react-query";
import { projectRpc } from "../../../core/shared/folders";
import { usePaseo, useRpc } from "../../../host/client";
import { useToast } from "../../../host/ui";
import { later } from "../../../kit/later";
import { friendlyError, withRetry } from "../../../kit/rpc-retry";
import { t } from "../../../core/shared/words";

/** What Paseo's "Open project" does with a typed path: a new session with this folder chosen. */
export function useOpenProject(host: string) {
  const toast = useToast(), paseo = usePaseo(), addProject = useRpc(projectRpc);
  return useMutation({
    mutationFn: async (path: string) => {
      // SUNSET 0.22.5: Remove the fallback branch, projectRpc, and core/server/files/project.ts.
      const { projects } = later(paseo), { id, name } = await withRetry(async () => {
        if (!projects.add) return addProject({ path });
        const { projectId, projectDisplayName } = await projects.add(path);
        return { id: projectId, name: projectDisplayName };
      });
      const project = paseo.projects.ref({ kind: "project", key: `${host}:${id}`, hostId: host, id });
      // The app hears of a new project a moment after the PC has made it, and refuses to open it until then.
      for (let left = 30; ; left--) {
        try { return project.open(); }
        catch { if (!left) throw Error(t("Added project {0}. Open it from the left sidebar.", name)); }
        await new Promise(resolve => setTimeout(resolve, 200));
      }
    },
    retry: false, onError: error => toast.error(friendlyError(error)),
  });
}
