import type { PluginTheme } from "../../host/contract";
import { type PluginClientContext, type PluginScreenProps, useWorkspaceLayout } from "../../host/client";
import { useMemo, useRef, useState } from "react";
import { Platform, Text, View } from "react-native";
import { Icon } from "../../host/ui";
import { useAndroidBack } from "../back";
import { SwipeGuard } from "../inside/swipe-guard";
import { fileNameOf } from "../../core/shared/file-types";
import { Question } from "../design/dialog";
import { Fold, useHead } from "../design/fold";
import { Show } from "../design/motion";
import { under } from "../design/menu-state";
import { Header, legible, line, type } from "../design/look";
import { deferred, IconButton } from "../design/ui";
import { viewerVisible } from "../visible";
import { allViewers, type FileNote, type FileParams, fileParams, type FileTool, type FileViewer, type PanelProps, type ViewerExtras } from "./registry";
import { t } from "../../core/shared/words";

const FileActions = deferred(async () => (await import("./actions")).FileActions);
const identity = (file: FileParams) => file.path.toLowerCase();

/** What a viewer says about its file: below the name in a phone's header (`head`), and all of it once that is pressed (`view`). */
export function useNote(theme: PluginTheme) {
  const [note, onNote] = useState<FileNote | null>(null), [why, setWhy] = useState(false), color = theme.colors.foregroundMuted;
  return { onNote, head: note ? { onTitle: () => setWhy(true), titleName: t("{0}, see reason", note.text),
    detail: <View style={{ ...line, gap: 4 }}><Icon name="Info" size={12} color={color} /><Text numberOfLines={1} style={{ flexShrink: 1, fontSize: type(theme).small, color }}>{note.text}</Text></View> } : {},
    view: why && note && <Question theme={theme} compact title={note.text} text={note.detail} close={() => setWhy(false)} answers={[{ label: t("OK"), onPress: () => setWhy(false) }]} /> };
}

// Phone viewers opened by the explorer should return to that same tab.
function androidPanel(Panel: FileViewer["Component"]) {
  return function WorkspaceViewer(props: PanelProps) {
    const workspace = useWorkspaceLayout(props.workspaceId);
    const backRef = useRef<() => boolean>(null), toolsRef = useRef<FileTool[]>(null);
    const [title, setTitle] = useState("");
    const [path, moved] = useState(props.params.path), [menu, setMenu] = useState<ReturnType<typeof under> | "copy" | null>(null), note = useNote(props.theme), [bare, setBare] = useState(false);
    // The header follows a viewer that moves on to another file.
    const tab = useMemo(() => ({ ...props.tab, setTitle(value: string | null) {
      setTitle(value ?? "");
      props.tab.setTitle(value);
    } }), [props.tab]);
    const visible = viewerVisible(props.tab.id);
    const active = useWorkspaceLayout(props.workspaceId, visible);
    const back = () => {
      const { tabs } = workspace.get();
      if (backRef.current?.()) return;
      const current = tabs.find(tab => tab.id === props.tab.id);
      const origin = props.params.folderTab;
      workspace.close(props.tab.id);
      // Paseo owns the confirmation dialog for a modified workspace tab.
      if (current?.modified) return;
      if (origin && tabs.some(tab => tab.id === origin)) {
        workspace.focus(origin);
        workspace.explorer.show();
      }
    };
    const claimBack = useAndroidBack(active, () => {
      if (!visible(workspace.get())) return false;
      if (menu) return setMenu(null);
      back();
    });
    const { bar, onDown } = useHead(props.params.path);
    return <View style={{flex:1}} onTouchStart={claimBack}>
      {/* Its place stays without it: the picture would jump otherwise. */}
      <Fold {...bar} head={<Show on={!bare}><Header theme={props.theme} middle title={title || fileNameOf(props.params.path)} {...note.head}
        before={<IconButton compact theme={props.theme} icon="ArrowLeft" label={t("Back")} onPress={back}/>}>
        <IconButton compact theme={props.theme} icon="EllipsisVertical" label={t("File menu")} onPress={event => setMenu(under(event))}/>
      </Header></Show>}><Panel {...props} tab={tab} backRef={backRef} toolsRef={toolsRef} onNote={note.onNote} leave={back} onBare={setBare} onDown={onDown} moved={moved} /></Fold>
      <FileActions props={props} path={path} tools={toolsRef} menu={menu} setMenu={setMenu} />
      {note.view}
      <SwipeGuard active={active} />
    </View>;
  };
}

export function registerFileViewers(client: PluginClientContext) {
  // A function each: a loop has one variable for all of its rounds on Android.
  allViewers().forEach(({ id, title, icon, Component }) => {
    const Panel = Platform.OS === "android" ? androidPanel(Component) : Component;
    client.addWorkspacePanel({ id, title, icon, params: fileParams, identity,
      Component: props => <Panel {...props} theme={legible(props.theme)} /> });
  });
}

// A screen has no workspace tab. Keep this adapter stable while its file is open.
export function EmbeddedViewer({ viewer, screen, path, id, setModified, ...extras }: ViewerExtras & Pick<PanelProps, "onDown" | "onNote"> & {
  viewer: FileViewer;
  screen: PluginScreenProps;
  path: string;
  id: string;
  backRef?: PanelProps["backRef"];
  setModified?(modified: boolean): void;
}) {
  const tab = useMemo(() => ({ id, state: undefined, setTitle() {}, setModified: setModified ?? (() => {}), setState() {} }), [id, setModified]);
  const Panel = viewer.Component;
  // The host path arrives after the source download. Keep the same CAD panel and camera.
  const key = JSON.stringify([screen.host.id, id, extras.timeline ? viewer.id : path]);
  return <Panel key={key} {...(screen as unknown as PanelProps)} {...extras} params={{ path }} tab={tab as PanelProps["tab"]} />;
}
