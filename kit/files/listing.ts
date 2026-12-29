import { folderKeys } from "./keys";
import { useRpc } from "../../host/client";
import { useCallback } from "react";
import { listDirectoryRpc, openListing } from "../../core/shared/folders";
import { withRetry } from "../rpc-retry";
import { keptListing, type Listing } from "./model";

/** How a folder is asked for, wherever one is shown. What one screen has read is there for the others. */
export function useListing(host: string) {
  const read = useRpc(listDirectoryRpc);
  /** Without `details` there are only names, which saves a look at each file on a slow share. */
  return useCallback((path: string, showHidden: boolean, details: boolean) => ({
    queryKey: folderKeys.listing(host, path, showHidden, details),
    queryFn: () => withRetry(() => read({ path, showHidden, details }), { timeoutMs: 14_000 }).then(openListing),
    // Read before a folder is gone to, it is not read once more when that is drawn.
    staleTime: 1_000,
    gcTime: 300_000,
    // What the PC refuses it refuses again, and meanwhile nothing would say so.
    retry: false,
    structuralSharing: (before: unknown, after: unknown) => keptListing(before as Listing | undefined, after as Listing),
  }), [host, read]);
}
