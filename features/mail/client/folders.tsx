import type { PluginTheme } from "../../../host/contract";
import { useRpc } from "../../../host/client";
import { Icon, ScrollView, useToast } from "../../../host/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { memo, useCallback, useMemo, useState } from "react";
import { ActivityIndicator, Text, useWindowDimensions, View } from "react-native";
import { Pressable } from "../../../kit/design/press";
import { changedLayout, type LayoutChange, type MailFolderLayout, mailFoldersRpc, mailLayoutRpc, mailSaveLayoutRpc } from "../shared";
import { friendlyError, withRetry } from "../../../kit/rpc-retry";
import { EMPTY_LAYOUT, type FolderRow, buildFolderTree, indexMailFolders, layoutWriter, moveFolder } from "./folder-tree";
import { blockColors, blockOf, BlockRow, corner, Count, Dots, Group, hoveredOf, ink, ListRow, TOUCH, type } from "../../../kit/design/look";
import { useStable } from "../../../kit/use-stable";
import { tip } from "../../../kit/web";
import { centeredRow, IconButton, KEPT, mailKeys } from "./ui";
import { t } from "../../../core/shared/words";

/** The folder shown; the default Inbox when `id` is empty. */
export interface FolderRef {
  id: string;
  storeId: string;
  name: string;
  kind: string;
}

export const INBOX: FolderRef = { id: "", storeId: "", name: t("Inbox"), kind: "inbox" };

const FOLDER_ICONS: Record<string, string> = {
  inbox: "Inbox",
  sent: "Send",
  drafts: "FilePen",
  deleted: "Trash2",
  junk: "ShieldAlert",
  outbox: "ArrowUpFromLine",
  store: "Archive",
  other: "Folder",
};

export const folderIcon = (kind: string) => FOLDER_ICONS[kind] ?? "Folder";

/** Shows a change at once and saves it on the PC, which has the last word about the rest. */
function useSaveLayout(hostId: string) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const save = useRpc(mailSaveLayoutRpc);
  const write = useMemo(() => layoutWriter(), [hostId]);
  return useCallback((change: LayoutChange) => {
    const queryKey = mailKeys.layout(hostId);
    // One read before this would take it back.
    void queryClient.cancelQueries({ queryKey });
    queryClient.setQueryData<MailFolderLayout>(queryKey, layout => changedLayout(layout, change));
    void write(change, change => withRetry(() => save(change), { attempts: 3, timeoutMs: 15_000 }))
      .then(saved => { if (saved) queryClient.setQueryData(queryKey, saved); })
      .catch(error => {
        toast.error(t("Couldn't save folder layout. {0}", friendlyError(error)));
        void queryClient.invalidateQueries({ queryKey });
      });
  }, [hostId, queryClient, save, toast, write]);
}

function useLayout(hostId: string) {
  const readLayout = useRpc(mailLayoutRpc);
  return useQuery({
    queryKey: mailKeys.layout(hostId),
    queryFn: () => withRetry(() => readLayout({}), { attempts: 3, timeoutMs: 15_000 }),
    ...KEPT,
  });
}

/** Below this the folders would leave a message less than 570 to stand in. */
const WIDE = 1400;
/** The folders beside the list on a computer, in full or as pictures only. */
export function FolderColumn(props: { theme: PluginTheme; hostId: string; current: FolderRef; onChoose(folder: FolderRef): void }) {
  const { width } = useWindowDimensions(), narrow = useLayout(props.hostId).data?.narrow ?? width < WIDE;
  return <View style={{ width: narrow ? 48 : 230 }}>
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingVertical: 6 }}><FolderPane {...props} compact={false} narrow={narrow} /></ScrollView>
  </View>;
}

/** The mail folder tree, a part for each mailbox: folders open and close, and in edit mode move up and down. A phone has it in a drawer; `narrow` says that a computer shows it in a column. */
export const FolderPane = memo(function FolderPane({ theme, compact, hostId, current, onChoose, narrow, fixed }: {
  theme: PluginTheme; compact: boolean; hostId: string; current: FolderRef; onChoose(folder: FolderRef): void; narrow?: boolean; /** Only to choose from. */ fixed?: boolean;
}) {
  const colors = theme.colors, paint = blockColors(colors), { edge } = blockOf(compact);
  const listFolders = useRpc(mailFoldersRpc);
  const folders = useQuery({
    queryKey: mailKeys.folders(hostId),
    queryFn: async () => {
      // Outlook does one thing after another, and this takes it longest. What the page around it asks for at the same moment goes first.
      await null;
      const { folders } = await withRetry(() => listFolders({}), { attempts: 3, timeoutMs: 45_000 });
      // Folders follow their mailbox's row, the only one that brings its id.
      let storeId = "";
      return { folders: folders.map(folder => ({ ...folder, storeId: storeId = folder.storeId || storeId })) };
    },
    ...KEPT,
  });
  const saved = useLayout(hostId);
  const saveLayout = useSaveLayout(hostId);
  const [editing, setEditing] = useState(false);

  const all = folders.data?.folders;
  const layout = saved.data ?? EMPTY_LAYOUT;
  const index = useMemo(() => indexMailFolders(all ?? []), [all]);
  const tree = useMemo(() => buildFolderTree(index, layout), [index, layout]);
  const mailboxStore = useMemo(() => all?.find((folder) => folder.kind === "store" && folder.mailbox)?.storeId, [all]);

  const toggle = useStable((row: FolderRow) => saveLayout({ expanded: { [row.id]: !row.expanded } }));
  const move = useStable((row: FolderRow, delta: -1 | 1) => saveLayout(moveFolder(tree, row, delta)));
  const press = useStable((row: FolderRow) => {
    if (row.kind !== "store" && !editing) onChoose({ id: row.id, storeId: row.storeId, name: row.name, kind: row.kind });
    else if (row.hasChildren) toggle(row);
  });

  const fold = narrow !== undefined && <IconButton theme={theme} compact={compact} icon={narrow ? "PanelLeftOpen" : "PanelLeftClose"} label={narrow ? t("Expand folders") : t("Collapse folders")} onPress={() => saveLayout({ narrow: !narrow })} />;
  const isActive = (row: { id: string; storeId: string; kind: string }) => row.kind !== "store" && (current.id ? current.id === row.id : row.kind === "inbox" && row.storeId === mailboxStore);

  if (folders.isError && !all) {
    if (narrow) return <View style={{ alignItems: "center" }}><IconButton theme={theme} compact={false} icon="RefreshCw" label={t("Couldn't load folders · Retry")} onPress={() => void folders.refetch()} /></View>;
    return <View style={{ alignItems: "center", gap: 8, padding: 12 }}>
      <Text style={{ color: colors.foreground, fontSize: type(theme, compact).text, textAlign: "center" }}>{friendlyError(folders.error)}</Text>
      <IconButton theme={theme} compact={compact} showLabel icon="RefreshCw" label={t("Retry")} onPress={() => void folders.refetch()} />
    </View>;
  }
  // A layout that cannot be read falls back to the defaults rather than hiding the folders.
  if (!all || saved.isPending) return <ActivityIndicator style={{ padding: 16 }} color={colors.foregroundMuted} />;

  if (narrow) {
    // Only those that a picture tells apart, and the one that is open.
    const known = (rows: { kind: string }[]) => rows.some(({ kind }) => FOLDER_ICONS[kind] && kind !== "store" && kind !== "other");
    const rows = (known(tree.rows) ? tree.rows : all).filter(row => row.kind !== "store" && (row.kind !== "other" || isActive(row)));
    if (!rows.some(isActive)) rows.push(...all.filter(isActive));
    return <View style={{ alignItems: "center", gap: 4 }}>
      {fold}
      {rows.map(row => {
        const active = isActive(row), name = row.name + (row.unread ? t(" · {0} unread", row.unread) : "");
        return <Pressable key={`${row.storeId}|${row.id}`} {...tip(name)} accessibilityRole="button" accessibilityLabel={name} aria-selected={active} onPress={() => onChoose({ id: row.id, storeId: row.storeId, name: row.name, kind: row.kind })}
          style={state => ({ width: 36, height: 36, alignItems: "center", justifyContent: "center", borderRadius: corner.button, backgroundColor: active ? paint.on : state.pressed || hoveredOf(state) ? paint.over : "transparent" })}>
          <Icon name={folderIcon(row.kind)} size={16} color={active ? ink(colors) : colors.foregroundMuted} />
          {/* Beside a picture there is room for one number only. */}
          {row.unread > 0 && <View style={{ position: "absolute", top: row.kind === "inbox" ? -4 : 4, right: row.kind === "inbox" ? -5 : 4 }}>
            {row.kind === "inbox" ? <Count theme={theme} count={row.unread} /> : <View style={{ width: 6, height: 6, borderRadius: corner.pill, backgroundColor: ink(colors) }} />}
          </View>}
        </Pressable>;
      })}
    </View>;
  }

  // On a phone the folders come first: their order is seldom changed.
  const order = <IconButton theme={theme} compact={compact} showLabel={editing} icon={editing ? "Check" : "ArrowUpDown"} label={editing ? t("Done") : t("Reorder")}
    tone={editing ? "accent" : undefined} onPress={() => setEditing(value => !value)} />;
  return (
    <View>
      {(editing || !compact && !fixed) && <View style={{ ...centeredRow, gap: 4, paddingHorizontal: edge }}>
        {!editing && fold}
        <Text style={{ flex: 1, paddingLeft: editing || !fold ? edge : 0, color: colors.foregroundMuted, fontSize: type(theme, compact).small }}>{editing ? t("Reorder within the same level") : t("Folders")}</Text>
        {order}
      </View>}
      {tree.rows.map((row, at) => (
        <FolderRowView key={`${row.storeId}|${row.id}`} theme={theme} compact={compact} row={row} editing={editing} active={isActive(row)} first={!at}
          onPress={press} onToggle={toggle} onMove={move} />
      ))}
      {compact && !editing && !fixed && <><Dots colors={colors} /><Group><ListRow theme={theme} title={t("Reorder")} onPress={() => setEditing(true)} /></Group></>}
    </View>
  );
});

const FolderRowView = memo(function FolderRowView({ theme, compact, row, editing, active, first, onPress, onToggle, onMove }: {
  theme: PluginTheme; compact: boolean; row: FolderRow; editing: boolean; active: boolean; first: boolean;
  onPress(row: FolderRow): void; onToggle(row: FolderRow): void; onMove(row: FolderRow, delta: -1 | 1): void;
}) {
  const colors = theme.colors, size = type(theme, compact), store = row.kind === "store", { edge, gap } = blockOf(compact);
  const turn = row.hasChildren && <Pressable accessibilityRole="button" accessibilityLabel={`${row.name} ${row.expanded ? t("Collapse") : t("Expand")}`} hitSlop={compact ? undefined : 4} onPress={() => onToggle(row)}
    style={{ width: compact ? TOUCH : 20, alignSelf: "stretch", alignItems: "center", justifyContent: "center" }}>
    <Icon name={row.expanded ? compact ? "ChevronUp" : "ChevronDown" : compact ? "ChevronDown" : "ChevronRight"} size={compact ? 16 : 13} color={colors.foregroundMuted} />
  </Pressable>;
  // On a phone what opens a folder stands at the end, for the thumb.
  const inside = <>
    {!compact && (turn || <View style={{ width: 20 }} />)}
    {!store && <Icon name={folderIcon(row.kind)} size={compact ? 22 : 15} color={active ? ink(colors) : colors.foregroundMuted} />}
    <Text numberOfLines={1} style={{ flex: 1, marginLeft: compact || store ? 0 : 8, color: store ? colors.foregroundMuted : active ? ink(colors) : colors.foreground,
      fontSize: store ? size.small : compact ? size.title : size.name, fontWeight: store || active || row.unread > 0 ? "600" : "400" }}>{row.name}</Text>
    {editing ? <>
      <IconButton theme={theme} compact={compact} icon="ChevronUp" label={t("Move {0} up", row.name)} disabled={row.first} onPress={() => onMove(row, -1)} />
      <IconButton theme={theme} compact={compact} icon="ChevronDown" label={t("Move {0} down", row.name)} disabled={row.last} onPress={() => onMove(row, 1)} />
    </> : <>
      {row.unread > 0 && (row.kind === "inbox" ? <Count theme={theme} count={row.unread} /> : !store && <Text style={{ color: colors.foregroundMuted, fontSize: size.small, fontWeight: "600" }}>{row.unread}</Text>)}
      {compact && turn}
    </>}
  </>;
  const press = { onPress: () => onPress(row), "aria-expanded": store || row.hasChildren ? row.expanded : undefined, "aria-selected": active }, end = editing || compact && turn ? 0 : compact ? 14 : 8;
  // Only the inbox has a red number: that is what waits for the user, while rules put into the others what may wait.
  return <>
    {compact && store && !first && <Dots colors={colors} />}
    <BlockRow {...press} {...{ colors, compact }} on={active}
      style={{ gap: compact ? 14 : 0, minHeight: compact ? store ? 40 : 48 : store ? 30 : 27, marginHorizontal: edge, marginBottom: gap, paddingVertical: 0, paddingLeft: compact ? 14 + Math.max(0, row.level - 1) * 16 : Math.max(0, row.level - 1) * 14, paddingRight: end }}>{inside}</BlockRow>
  </>;
});
