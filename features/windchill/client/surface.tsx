import type { PluginTheme } from "../../../host/contract";
import { HtmlFrame, type HtmlFrameHandle } from "../../../host/ui";
import { memo, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import type { Mesh } from "../shared";
import { corner, type as sizes } from "../../../kit/design/look";
import { frameTheme } from "../../../kit/viewer/frame";
import { stepViewerHtml } from "../../../kit/frames/step-viewer.generated";
import { speaking } from "../../../kit/speaking";
import { t } from "../../../core/shared/words";

// The lightweight OL surface has material groups, not the STEP product tree.
const page = speaking(stepViewerHtml) + `<style>
#toolList,#card,#size,#hidden{display:none!important}
#toolbar .tool{min-width:44px;height:44px}
#toolbar .tool span{display:none}
</style>`;

/** Its parts are rows of the block that it stands in. */
export const WindchillSurface = memo(function WindchillSurface({ theme, mesh, picture, compact, lockScroll }: {
  theme: PluginTheme; mesh: Mesh | null; picture: string; compact: boolean; lockScroll?(locked: boolean): void;
}) {
  const frame = useRef<HtmlFrameHandle>(null);
  const [failed, setFailed] = useState(false);
  const lock = (locked: boolean) => lockScroll?.(locked), fail = () => { lock(false); setFailed(true); };
  useEffect(() => () => lockScroll?.(false), [lockScroll]);
  useEffect(() => { frame.current?.postMessage({ type: "theme", theme: frameTheme(theme) }); }, [theme]);
  const says = (text: string) => <Text style={{ paddingHorizontal: compact ? 14 : 10, paddingVertical: 8, fontSize: sizes(theme, compact).small, color: theme.colors.foregroundMuted }}>{text}</Text>;
  if (!mesh || failed) {
    return picture && /^data:image\/(jpeg|png);base64,[a-zA-Z0-9+/=]+$/.test(picture) ?
      <View style={{ height: compact ? 230 : 310, borderRadius: corner.card, overflow: "hidden", backgroundColor: "white" }}>
        <HtmlFrame fill html={'<style>html,body{height:100%;margin:0;background:white}img{width:100%;height:100%;object-fit:contain}</style><img src="' + picture + '">'}/>
      </View> : says(t("Preview unavailable."));
  }
  return <>
    <View style={{ height: compact ? 340 : 425 }}
      onTouchStart={() => lock(true)} onTouchEnd={() => lock(false)} onTouchCancel={() => lock(false)}>
      <HtmlFrame ref={frame} fill scrollEnabled={false} html={page}
        onError={e => { if (e.type === "load" || e.type === "script") fail(); }}
        onMessage={event => {
          const { type, gzip } = (event ?? {}) as { type?: string; gzip?: boolean };
          // A web view too old to unpack the surface shows the picture.
          if (type === "failed" || (type === "ready" && !gzip)) return fail();
          if (type !== "ready") return;
          const { data, meta, ...sizes } = mesh;
          for (const message of [
            { type: "init", compact, lightweight: true, theme: frameTheme(theme), ...sizes, chunks: 1,
              // The viewer unpacks by runs, and this surface is one, laid out as it is.
              meta: { ...meta as object, runs: [[mesh.unpacked, 1]] } },
            { type: "chunk", index: 0, data }, { type: "done" },
          ]) frame.current?.postMessage(message);
        }} />
    </View>
    {says(t("Lightweight 3D"))}
  </>;
});
