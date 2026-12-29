import { useRef, useState } from "react";

/** Keep a password only for its path in the open tab. Only the attempt number goes in the query key. */
export function useDocumentOpen(path: string, beforeReload?: () => void) {
  const [reload, setReload] = useState(0);
  const password = useRef<{ path: string; text: string }>(undefined);
  const typed = password.current?.path === path ? password.current.text : undefined;
  const again = () => {
    beforeReload?.();
    setReload(value => value + 1);
  };
  const onPassword = (text: string) => {
    password.current = { path, text };
    again();
  };
  return { reload, again, typed, lock: { tried: typed !== undefined, onPassword, onRetry: again } };
}
