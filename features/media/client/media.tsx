import { useRpc, useWorkspaceLayout } from "../../../host/client";
import { HtmlFrame, type HtmlFrameHandle } from "../../../host/ui";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { mediaCloseRpc, mediaOpenRpc, type MediaQuality, mediaReadRpc } from "../shared";
import { fileNameOf } from "../../../core/shared/file-types";
import { friendlyError, withRetry } from "../../../kit/rpc-retry";
import { ErrorView } from "../../../kit/design/ui";
import type { PanelProps } from "../../../kit/viewer/registry";
import { frameTheme } from "../../../kit/viewer/frame";
import { mediaViewerHtml } from "../frames/media-viewer.generated";
import { PATIENT } from "../../../kit/viewer/transfer";
import { speaking } from "../../../kit/speaking";
import { t } from "../../../core/shared/words";

const page = speaking(mediaViewerHtml);

/** The quality picked last, for the next video too. */
let preferred: MediaQuality = "auto";

export function MediaPanel(props: PanelProps) {
  const { host, params, tab, theme } = props;
  const [attempt, retry] = useState(0);
  const [error, fail] = useState("");
  const name = fileNameOf(params.path);
  const { setTitle } = tab;
  useEffect(() => setTitle(name), [name, setTitle]);

  if (error || !HtmlFrame) return <ErrorView theme={theme} icon="FileX"
    message={error || t("Update the Paseo app to view media.")}
    onRetry={() => { fail(""); retry(n => n + 1); }} />;

  return <Player key={JSON.stringify([host.id, params.path, attempt])} {...props} fail={fail} />;
}

function Player({ theme, layout, workspaceId, params, tab, fail }: PanelProps & { fail(message: string): void }) {
  const open = useRpc(mediaOpenRpc);
  const read = useRpc(mediaReadRpc);
  const close = useRpc(mediaCloseRpc);
  const frame = useRef<HtmlFrameHandle>(null);
  const active = useRef({ generation: 0, session: "", index: 0, pending: false }).current;
  const stop = () => {
    active.generation++;
    if (active.session) void close({ session: active.session }).catch(() => {});
    active.session = "";
    active.pending = false;
  };
  useLayoutEffect(() => stop, []);
  const worn = useMemo(() => frameTheme(theme, layout.compact), [theme, layout.compact]);
  useEffect(() => { frame.current?.postMessage({ type: "theme", theme: worn }); }, [worn]);

  const message = async (value: unknown) => {
    const msg = value as { type?: string; mode?: string; start?: number; generation?: number; quality?: MediaQuality; picked?: MediaQuality; /** What plays already stays if this fails. */ spare?: boolean };
    if (msg?.type === "open") {
      stop();
      const generation = active.generation;
      if (msg.picked) preferred = msg.picked;
      const mode = msg.mode === "stream" || msg.mode === "original" ? msg.mode : "auto";
      try {
        // An answer that got lost leaves a player on the PC, which goes by itself.
        const info = await withRetry(() => open({ path: params.path, start: msg.start ?? 0, mode, quality: msg.quality ?? preferred }),
          { ...PATIENT, shouldContinue: () => generation === active.generation });
        if (generation !== active.generation) {
          void close({ session: info.session }).catch(() => {});
          return;
        }
        active.session = info.session;
        active.index = 0;
        const { mime, video, duration, bytes, quality } = info;
        frame.current?.postMessage({ type: "init", generation, mime, video, duration, bytes, quality, preferred,
          name: fileNameOf(params.path), theme: worn });
      } catch (error) {
        if (generation === active.generation && !msg.spare) fail(friendlyError(error));
      }
      return;
    }
    if (msg?.generation !== active.generation) return;
    if (msg.type === "error") return fail(t("Can't play on this device, or the file is corrupted."));
    if (msg.type !== "read" || !active.session || active.pending) return;
    const { generation, session, index } = active;
    const current = () => generation === active.generation;
    active.pending = true;
    try {
      const chunk = await withRetry(() => read({ session, index }), { ...PATIENT, shouldContinue: current });
      if (!current()) return;
      active.pending = false;
      active.index++;
      frame.current?.postMessage({ type: "chunk", generation, ...chunk });
      if (chunk.done) {
        active.session = "";
        void close({ session }).catch(() => {});
      }
    } catch (error) {
      if (current()) fail(friendlyError(error));
    }
  };

  return <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
    {workspaceId && <PauseHidden workspaceId={workspaceId} tab={tab} frame={frame} />}
    <HtmlFrame ref={frame} html={page} fill scrollEnabled={false} onMessage={message}
      onError={event => fail(t("Couldn't open media viewer. {0}", event.message))} />
  </View>;
}

function PauseHidden({ workspaceId, tab, frame }: Pick<PanelProps, "workspaceId" | "tab"> & {
  frame: { current: HtmlFrameHandle | null };
}) {
  const visible = useWorkspaceLayout(workspaceId, state =>
    state.focusedTabId === tab.id || state.panes.some(pane => pane.activeTabId === tab.id));
  useEffect(() => {
    if (!visible) frame.current?.postMessage({ type: "pause" });
  }, [visible, frame]);
  return null;
}
