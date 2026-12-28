import { FILE_PANEL, type PluginClientContext, type PluginTimelineItemProps, useAgent, useRpc, useWorkspaceLayout } from "../../../host/client";
import { Icon, useToast } from "../../../host/ui";
import { useQuery } from "@tanstack/react-query";
import { type Context, createContext, useContext, useMemo } from "react";
import { Text, View } from "react-native";
import { Pressable } from "../../../kit/design/press";
import { z } from "zod";
import { findPaths, type Found, isDrivePath, isSharePath, keyOf, lineOf, type Linked, linkedPath, linkPaths, mayHavePaths, namesFile, namesOurs, paseoCan, type Place } from "../shared/paths";
import { extensionOf, fileNameOf } from "../../../core/shared/file-types";
import { shortcutRpc } from "../../../core/shared/folders";
import { locateRpc } from "../shared";
import { hasTable } from "../shared/tables";
import { Body } from "./table";
import { blockColors, corner, ink, line, TOUCH, type } from "../../../kit/design/look";
import { friendlyError, withRetry } from "../../../kit/rpc-retry";
import { useStable } from "../../../kit/use-stable";
import { nativePath } from "../../../kit/files/model";
import { showFolders } from "../../../kit/files/show";
import { viewerFor } from "../../../kit/viewer/registry";
import { isElsewhere, LinkContext, type LinkEnvironment, type OpenLink, openingWith } from "../../../kit/inside/links";
import { t } from "../../../core/shared/words";

/**
 * Messages of the AI with file paths or tables in them, drawn again by this plugin with links on the paths
 * and what can be done with a table under it. All of it happens on this device and the PC; the AI is neither
 * asked nor told, so no tokens are used. All others, also those whose whole paths Paseo links itself, stay Paseo's own.
 */
const KIND = "message-with-paths", VERSION = 1;
/** Paseo shows only the beginning of longer messages. */
const LONGEST = 32_000;
type Props = PluginTimelineItemProps<{ text: string }>;
const ours = (path: string) => !!viewerFor(extensionOf(path)) || extensionOf(path) === "lnk";

/** The paths in the messages seen last, none in one that only has a table, or null for one that stays Paseo's. It asks about all those of a chat again whenever there is one more, and a long chat has hundreds. */
const read = new Map<string, Found[] | null>();
function pathsOf(text: string): Found[] | null {
  let found = read.get(text);
  if (found !== undefined) return found;
  found = text.length <= LONGEST && (mayHavePaths(text) || namesOurs(text, ours)) ? findPaths(text, ours) : [];
  if (text.length > LONGEST || !namesFile(text) && !hasTable(text) && found.every(one => paseoCan(text, one, ours))) found = null;
  read.set(text, found);
  if (read.size > 500) read.delete(read.keys().next().value!);
  return found;
}
export const redrawn = (text: string) => !!pathsOf(text);

function Message({ agentId: chat, item, theme, layout: { compact }, host, workspaceId, base, context }: Props & {
  workspaceId: string; base: string; context: Context<LinkEnvironment | null>;
}) {
  const { text } = item.data, environment = useContext(context);
  const layout = useWorkspaceLayout(workspaceId), toast = useToast(), locate = useRpc(locateRpc), shortcut = useRpc(shortcutRpc);
  const found = useMemo(() => pathsOf(text) ?? [], [text]);
  // File servers are left out: the PC only asks those when a link is pressed.
  const paths = useMemo(() => [...new Set(found.flatMap(one => one.options.map(option => option.path)))].filter(path => !isSharePath(path)), [found]);
  const { data } = useQuery({
    queryKey: ["chat-paths", host.id, chat, base, paths],
    queryFn: () => withRetry(() => locate({ base, chat, paths })),
    enabled: paths.length > 0, retry: false, staleTime: 60_000, gcTime: 600_000, refetchOnWindowFocus: false,
  });
  const { shown, links } = useMemo(() => {
    const known = new Map<string, Place | null>(data?.map((place, i) => [paths[i], place]));
    const { text: shown, links } = linkPaths(text, found, path => known.get(path));
    return { shown, links };
  }, [text, found, paths, data]);

  const open = useStable((async (target, disposition) => {
    const paseo = environment?.configRef.current.onOpenWorkspaceFile;
    // Paseo keeps where a name was found for every chat of the folder, and each may mean another file by it.
    const known: Linked | undefined = links.get(keyOf(target.path)), name = !known && isElsewhere(target.path) ? lineOf(target.raw).path : "";
    const path = known?.path ?? (name || linkedPath(target.path));
    // A path inside the project, which Paseo has always linked.
    if (!known && !name && !isDrivePath(path) && !isSharePath(path)) return paseo?.(target, disposition);
    try {
      let place = known?.directory === undefined ? (await locate({ base, chat, paths: [path], pressed: true }))[0] : { path, directory: known.directory };
      if (!place) return toast.error(t("Not found on this PC · {0}", nativePath(path, true)));
      if (!place.directory && extensionOf(place.path) === "lnk") place = await shortcut({ path: place.path });
      if (place.directory) return showFolders(layout, place.path);
      const viewer = viewerFor(extensionOf(place.path))?.id;
      if (viewer) layout.open({ panelId: viewer, params: { path: nativePath(place.path, true), chat } });
      else if (paseo) paseo({ raw: place.path, path: place.path, lineStart: target.lineStart, lineEnd: target.lineEnd }, disposition);
      else layout.open({ panelId: FILE_PANEL, params: { path: nativePath(place.path, true) } });
    } catch (error) { toast.error(friendlyError(error)); }
  }) satisfies OpenLink);
  const find = useStable(async (name: string) => (await locate({ base, chat, paths: [name], pressed: true }))[0]?.path);
  const mine = useMemo(() => environment && openingWith(environment, open, find), [environment, open, find]);

  if (mine) return <context.Provider value={mine}><Body text={shown} theme={theme} compact={compact} /></context.Provider>;
  return <Buttons text={text} links={[...links.values()]} theme={theme} compact={compact} open={link => void open({ raw: link.path, path: link.path, lineStart: link.line }, "preferred")} />;
}

/** For a Paseo whose links cannot be reached: the message as it is, with its paths below it. */
function Buttons({ text, links, theme, compact, open }: { text: string; links: Linked[]; theme: Props["theme"]; compact: boolean; open(link: Linked): void }) {
  return <View style={{ gap: 6 }}>
    <Body text={text} theme={theme} compact={compact} />
    {links.map(link => <Pressable key={link.path} accessibilityRole="link" accessibilityLabel={link.path} onPress={() => open(link)}
      style={({ pressed }) => ({ ...line, gap: 8, minHeight: TOUCH, paddingHorizontal: 12, borderRadius: corner.card,
        backgroundColor: blockColors(theme.colors)[pressed ? "over" : "rest"] })}>
      <Icon name={link.directory || !extensionOf(link.path) ? "Folder" : "File"} size={18} color={ink(theme.colors)} />
      <Text numberOfLines={1} ellipsizeMode="middle" style={{ flex: 1, color: ink(theme.colors), fontSize: type(theme).text }}>{fileNameOf(link.path) || link.path}</Text>
    </Pressable>)}
  </View>;
}

const schema = z.object({ text: z.string() });
const NOWHERE = createContext<LinkEnvironment | null>(null);

export function registerChatPaths(client: PluginClientContext) {
  client.addTimelineRenderer({ kind: KIND, version: VERSION, schema, Component: function MessageWithPaths(props: Props) {
    const workspaceId = useAgent(props.agentId, agent => agent?.workspaceId ?? ""), base = useAgent(props.agentId, agent => agent?.cwd ?? "");
    if (!workspaceId) return <Body text={props.item.data.text} theme={props.theme} compact={props.layout.compact} />;
    return <LinkContext>{context =>
      <Message {...props} workspaceId={workspaceId} base={base ?? ""} context={context ?? NOWHERE} />}</LinkContext>;
  } });
  // Text still being written is Paseo's, which shows it as it comes.
  client.addTimelineTransformer({ id: "file-paths", query: { itemType: "assistant_message" }, transform: ({ item: { text }, phase }) =>
    phase === "complete" && redrawn(text) ? { items: [{ type: "plugin", kind: KIND, version: VERSION, data: { text } }] } : undefined });
}
