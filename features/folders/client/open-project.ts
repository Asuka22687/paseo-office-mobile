import { useMutation } from "@tanstack/react-query";
import { usePaseo } from "../../../host/client";
import { useToast } from "../../../host/ui";
import { friendlyError, withRetry } from "../../../kit/rpc-retry";
import { t } from "../../../core/shared/words";

/** What Paseo's "Open project" does with a typed path: a new session with this folder chosen. */
export function useOpenProject(host: string) {
  const toast = useToast(), paseo = usePaseo();
  return useMutation({
    mutationFn: async (path: string) => {
      const { projectId: id, projectDisplayName: name } = await withRetry(() => paseo.projects.add(path));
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
