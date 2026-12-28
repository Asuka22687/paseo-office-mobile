import { useRpc } from "../../../host/client";
import { HtmlFrame, type HtmlFrameHandle } from "../../../host/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { fileNameOf } from "../../../core/shared/file-types";
import { listDirectoryRpc, openListing, photo, thumbnailsRpc } from "../../../core/shared/folders";
import { isTransportError, withRetry } from "../../../kit/rpc-retry";
import { ErrorView } from "../../../kit/design/ui";
import { normalizePath, parentOf, sortedEntries, SORTS } from "../../../kit/files/model";
import type { PanelProps } from "../../../kit/viewer/registry";
import { frameTheme } from "../../../kit/viewer/frame";
import { photoViewerHtml } from "../frames/photo-viewer.generated";
import { PATIENT } from "../../../kit/viewer/transfer";
import { speaking } from "../../../kit/speaking";
import { t } from "../../../core/shared/words";

const page = speaking(photoViewerHtml);

// A new view or refresh must not join a read still in flight for the same path.
let nextRead = 0;

/** A photo, with the others of its folder a swipe away in the order the folder tab shows them. */
export function PhotoPanel({ host, theme, layout, params, tab, moved, toolsRef, leave, onBare }: PanelProps) {
  const first = normalizePath(params.path);
  const list = useRpc(listDirectoryRpc);
  const read = useRpc(thumbnailsRpc);
  const queryClient = useQueryClient();
  const frame = useRef<HtmlFrameHandle>(null);
  const [error, setError] = useState("");
  const { setTitle } = tab;

  const [field, order] = (params.sort ?? "name").split(" ");
  const sort = SORTS.find(item => item === field) ?? "name";
  const folder = useQuery({
    // The folder tab's own query, so its listing is usually here already.
    queryKey: ["folders", host.id, parentOf(first), true, true],
    queryFn: () => withRetry(() => list({ path: parentOf(first), showHidden: true, details: true }), PATIENT).then(openListing),
    staleTime: 30_000, gcTime: 90_000, retry: false, refetchOnWindowFocus: false,
  });
  const shown = useRef(first), kept = useRef([first]);
  const place = (paths: string[]) => paths.findIndex(path => path.toLowerCase() === shown.current.toLowerCase());
  // The photo itself does not wait for the listing. That is read again after any change in the folder, so the page hears only of other photos.
  const paths = useMemo(() => {
    const photos = (folder.data ? sortedEntries(folder.data, sort, order === "desc") : []).filter(entry => entry.kind === "file" && photo.test(entry.name)).map(entry => entry.path);
    const found = place(photos) < 0 ? [shown.current] : photos;
    return kept.current = kept.current.join("\n") === found.join("\n") ? kept.current : found;
  }, [folder.data, sort, order]);

  const worn = useMemo(() => frameTheme(theme, layout.compact), [theme, layout.compact]);
  /** `anew` also replaces the photo on screen. */
  const init = (anew = false) => frame.current?.postMessage({ type: "init", names: paths.map(fileNameOf), index: place(paths), theme: worn, anew, closes: !!leave });
  const ready = useRef(false);
  useEffect(() => { if (ready.current) init(); }, [paths]);
  useEffect(() => { frame.current?.postMessage({ type: "theme", theme: worn }); }, [worn]);
  // A photo changed on the PC shows when it is opened again, not when an older copy has run out.
  const reading = useRef(0);
  if (!reading.current) reading.current = ++nextRead;
  // No other viewer or later refresh can use this reading's images.
  const forget = () => queryClient.removeQueries({ queryKey: ["photo", host.id, reading.current] });
  useEffect(() => forget, [queryClient, host.id]);
  useImperativeHandle(toolsRef, () => [{ icon: "RotateCw", label: t("Refresh"), run: () => {
    forget();
    reading.current = ++nextRead;
    // Those on their way may be stuck. They are neither waited for nor shown.
    sending.current = 0;
    wanted.current.clear();
    void folder.refetch();
    init(true);
  } }]);

  const wanted = useRef(new Set<string>()), sending = useRef(0);
  /** The photo on screen goes first, then the ones beside it. Those swiped past meanwhile stay on the PC. */
  const send = async () => {
    const at = place(kept.current), path = [at, at + 1, at - 1].map(index => kept.current[index]).find(near => wanted.current.has(near));
    if (!path || !frame.current || sending.current > 1) return;
    wanted.current.delete(path);
    sending.current++;
    const id = reading.current;
    const data = await queryClient.fetchQuery({
      queryKey: ["photo", host.id, id, path], staleTime: ({ state }) => state.data ? 60_000 : 0, gcTime: 60_000, retry: false,
      queryFn: async () => (await withRetry(() => read({ paths: [path], size: "full" })))[0] ?? null,
    }).catch(error => {
      if (id !== reading.current || !isTransportError(error)) return null;
      wanted.current.add(path);
      return undefined;
    });
    if (id !== reading.current) return;
    sending.current--;
    // Without a connection it goes on trying, for the photo on screen by then.
    if (data === undefined) return void setTimeout(send, 2_000);
    frame.current?.postMessage({ type: "photo", index: kept.current.indexOf(path), name: fileNameOf(path), data });
    void send();
  };
  const onMessage = (value: unknown) => {
    const { type, index, on } = (value ?? {}) as { type?: string; index?: number; on?: boolean };
    if (type === "close") return leave?.();
    if (type === "bare") return onBare?.(!!on);
    if (type === "ready") {
      ready.current = true;
      init();
    } else if (typeof index !== "number") return;
    else if (type === "want" && kept.current[index]) wanted.current.add(kept.current[index]);
    else if (type === "at" && kept.current[index]) {
      shown.current = kept.current[index];
      setTitle(fileNameOf(shown.current));
      moved?.(shown.current);
    }
    void send();
  };

  if (error || !HtmlFrame) return <ErrorView theme={theme} icon="FileX" message={error || t("Update the Paseo app to view photos.")}
    onRetry={() => setError("")} />;
  return <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
    <HtmlFrame ref={frame} html={page} fill scrollEnabled={false} onMessage={onMessage}
      onError={event => setError(t("Couldn't open photo viewer. {0}", event.message))} />
  </View>;
}
