import type { PluginTheme } from "../../../host/contract";
import { useRpc } from "../../../host/client";
import { FlatList, Icon, TextInput } from "../../../host/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Image, Text, type TextInput as NativeTextInput, View } from "react-native";
import { createRpc, inspectRpc, propertiesRpc, recycleRpc, renameRpc, thumbnailsRpc, type FolderEntry } from "../../../core/shared/folders";
import { friendlyError, withRetry } from "../../../kit/rpc-retry";
import { Answers, Dialog, Facts } from "../../../kit/design/dialog";
import { fieldStyle, fileSize, IconButton, LoadingView } from "../../../kit/design/ui";
import { fileIcon } from "../../../kit/files/icons";
import { nativePath, parentOf } from "../../../kit/files/model";
import { corner, ink, line, ROW, RowBody, RowLine, rowPlace, type } from "../../../kit/design/look";
import { Sheet } from "../../../kit/design/sheet";
import { t } from "../../../core/shared/words";

export type DialogAction = { kind: "properties" | "recycle" | "preview" | "rename" | "create"; entries: FolderEntry[] };
const labels = { properties: t("Properties"), recycle: t("Move to Recycle Bin?"), preview: t("Preview"), rename: t("Rename"), create: t("New folder") };

type DialogProps = {
  action: DialogAction; host: string; theme: PluginTheme; compact: boolean; close(): void; open(): void;
  /** After a change: `gone` no longer exist under their old path, `made` is what to select. */
  changed(message: string, gone: string[], made?: string): void;
  /** One that failed may be half done, or done without the answer getting here. */
  failed(): void;
};

/** The dialog a long press opens. Each kind mounts only its own queries. */
export function FileDialog(props: DialogProps) {
  const { kind, entries } = props.action;
  const [busy, setBusy] = useState(false);
  const Body = kind === "preview" ? Preview : kind === "properties" ? Properties : kind === "recycle" ? Recycle : NameForm;
  const title = kind === "preview" ? entries[0].name : labels[kind];
  return <Dialog theme={props.theme} compact={props.compact} typing={Body === NameForm} title={title} close={() => { if (!busy) props.close(); }}><Body {...props} setBusy={setBusy} /></Dialog>;
}
type BodyProps = DialogProps & { setBusy(busy: boolean): void };

function Problem({ theme, error }: { theme: PluginTheme; error: unknown }) {
  return error ? <Text selectable style={{ fontSize: type(theme).text, color: theme.colors.statusDanger }}>{friendlyError(error)}</Text> : null;
}

function Preview({ action: { entries: [{ path, modifiedAt }] }, host, theme, compact, close, open }: BodyProps) {
  const read = useRpc(thumbnailsRpc);
  const { data, error, isPending } = useQuery({
    queryKey: ["folder-preview", host, path, modifiedAt], queryFn: async () => (await withRetry(() => read({ paths: [path], size: "large" })))[0] ?? null,
    retry: false, gcTime: 10000, staleTime: 10000,
  });
  return <>
    {isPending ? <LoadingView theme={theme} /> : data ?
      <Image source={{ uri: "data:image/jpeg;base64," + data }} resizeMode="contain" style={{ width: "100%", height: 340, borderRadius: corner.button }} /> :
      !error && <Text style={{ fontSize: type(theme).text, color: theme.colors.foregroundMuted }}>{t("No preview available for this file.")}</Text>}
    <Problem theme={theme} error={error} />
    <Answers theme={theme} compact={compact} answers={[{ label: t("Close"), onPress: close }, { label: t("Open"), tone: "accent", onPress: open }]} />
  </>;
}

function Properties({ action: { entries: [{ path, name }] }, host, theme, compact, close }: BodyProps) {
  const read = useRpc(propertiesRpc);
  const { data, error } = useQuery({
    queryKey: ["folder-info", host, path], queryFn: () => withRetry(() => read({ path })), gcTime: 0, retry: false, refetchOnWindowFocus: false,
  });
  return <>
    <Facts theme={theme} compact={compact} facts={[[t("Name"), name], [t("Location"), nativePath(parentOf(path) ?? path, /^([a-z]:|\/\/)/i.test(path))], ...data ? [
      [t("Size"), t("{0} ({1} {1|byte|bytes})", fileSize(data.size), data.size.toLocaleString())],
      data.directory && [t("Contents"), t("{0} {0|file|files} · {1} {1|folder|folders}", data.files.toLocaleString(), data.directories.toLocaleString())],
      [t("Modified"), new Date(data.modifiedAt).toLocaleString()], [t("Created"), new Date(data.createdAt).toLocaleString()],
    ] satisfies Parameters<typeof Facts>[0]["facts"] : []]} />
    {data?.partial && <Text style={{ fontSize: type(theme, compact).small, color: theme.colors.foregroundMuted }}>{t("Partial total. Items that were inaccessible or took too long were skipped.")}</Text>}
    {!data && !error && <LoadingView theme={theme} label={t("Calculating size and count")} />}
    <Problem theme={theme} error={error} />
    <Answers theme={theme} compact={compact} answers={[{ label: t("Close"), onPress: close }]} />
  </>;
}

function Recycle({ action: { entries }, host, theme, compact, close, changed, failed, setBusy }: BodyProps) {
  const inspect = useRpc(inspectRpc);
  const recycle = useRpc(recycleRpc);
  const paths = entries.map(entry => entry.path);
  // The versions shown here are the ones deleted. A file that changes meanwhile is refused.
  const info = useQuery({
    queryKey: ["folder-inspect", host, paths], queryFn: () => withRetry(() => inspect({ paths })), gcTime: 0, retry: false, refetchOnWindowFocus: false,
  });
  const remove = useMutation({
    mutationFn: (items: { path: string; version: string }[]) => recycle({ items }), retry: false,
    onMutate: () => setBusy(true), onSettled: () => setBusy(false),
    onSuccess: () => changed(t("Moved to Recycle Bin"), paths), onError: failed,
  });
  const folders = info.data?.filter(item => item.directory).length ?? 0;
  const words = type(theme, compact), size = info.data?.reduce((sum, item) => sum + (item.directory ? 0 : item.size), 0) ?? 0;
  return <>
    <Text style={{ color: theme.colors.foreground, fontSize: words.text }}>{entries.slice(0, 8).map(entry => entry.name).join("\n") + (entries.length > 8 ? t("\nand {0} more", entries.length - 8) : "")}</Text>
    {info.data ? (folders > 0 || size > 0) && <Text style={{ color: theme.colors.foregroundMuted, fontSize: words.small }}>
      {[folders > 0 && t("Including folder contents"), size > 0 && (folders ? t("Files ") : "") + fileSize(size)].filter(Boolean).join(" · ")}
    </Text> : !info.error && <LoadingView theme={theme} label={t("Checking items")} />}
    <Problem theme={theme} error={remove.error ?? info.error} />
    <Answers theme={theme} compact={compact} answers={[{ label: t("Cancel"), disabled: remove.isPending, onPress: close },
      info.data && !remove.isError && { label: remove.isPending ? t("Moving") : t("Move"), tone: "danger", disabled: remove.isPending, onPress: () => remove.mutate(info.data.map(({ path, version }) => ({ path, version }))) }]} />
  </>;
}

/** Rename and New folder. For a new folder the entry is the folder it goes in. */
function NameForm({ action: { kind, entries: [entry] }, theme, compact, close, changed, failed, setBusy }: BodyProps) {
  const creating = kind === "create";
  const rename = useRpc(renameRpc);
  const create = useRpc(createRpc);
  const [name, setName] = useState(creating ? t("New folder") : entry.name), field = useRef<NativeTextInput>(null);
  const save = useMutation({
    mutationFn: () => (creating ? create : rename)({ path: entry.path, name: name.trim() }), retry: false,
    onMutate: () => setBusy(true), onSettled: () => setBusy(false),
    onSuccess: made => changed(creating ? t("Folder created") : t("Renamed"), creating ? [] : [entry.path], made), onError: failed,
  });
  const ready = !!name.trim() && (creating || name.trim() !== entry.name) && !save.isPending;
  const dot = !creating && entry.kind === "file" ? entry.name.lastIndexOf(".") : -1;
  const extension = dot > 0 ? entry.name.slice(dot) : "";
  /** What is typed first replaces the name, and leaves what kind of file it is. */
  const pickStem = () => {
    const end = name.length - extension.length;
    // A browser puts the cursor at the end after it has told of the focus.
    setTimeout(() => {
      const box = field.current as (NativeTextInput & { setSelectionRange?(from: number, to: number): void }) | null;
      if (box?.setSelectionRange) box.setSelectionRange(0, end); else box?.setSelection?.(0, end);
    }, 0);
  };
  return <>
    <TextInput ref={field} value={name} onChangeText={setName} autoFocus autoCorrect={false} autoCapitalize="none" returnKeyType="done"
      accessibilityLabel={t("Name")} onSubmitEditing={() => { if (ready) save.mutate(); }} onFocus={pickStem} style={fieldStyle(theme, compact)} />
    {!!extension && !name.trim().toLowerCase().endsWith(extension.toLowerCase()) &&
      <Text style={{ fontSize: type(theme, compact).small, color: theme.colors.foregroundMuted }}>{t("Changing the extension ({0}) may make this file unreadable.", extension)}</Text>}
    <Problem theme={theme} error={save.error} />
    <Answers theme={theme} compact={compact} answers={[{ label: t("Cancel"), disabled: save.isPending, onPress: close },
      { label: save.isPending ? t("Saving") : creating ? t("Create") : t("Replace"), tone: "accent", disabled: !ready, onPress: () => save.mutate() }]} />
  </>;
}

/** Everything picked, which may come from several searches and folders, to look through or leave out. */
export function PickedList({ theme, entries, drop, close }: { theme: PluginTheme; entries: FolderEntry[]; drop(path: string): void; close(): void }) {
  const c = theme.colors;
  return <Sheet theme={theme} compact title={t("{0} selected", entries.length)} close={close} height={entries.length * ROW}>
      <FlatList data={entries} keyExtractor={entry => entry.path} initialNumToRender={12} renderItem={({ item, index }) =>
        <View style={{ ...line, ...rowPlace(true, ROW), gap: 12, paddingLeft: 14, paddingRight: 4 }}>
          <RowBody theme={theme} title={item.name} middle icon={item.kind === "directory" ? <Icon name="Folder" size={22} color={ink(c)} /> : <Icon icon={fileIcon(item.name)} size={22} />}
            detail={<Text numberOfLines={1} ellipsizeMode="head" style={{ color: c.foregroundMuted, fontSize: type(theme).small }}>{parentOf(item.path)}</Text>}
            end={<IconButton theme={theme} compact icon="X" label={t("Remove {0}", item.name)} onPress={() => drop(item.path)} />} />
          {index < entries.length - 1 && <RowLine colors={c} from={50} />}
        </View>} />
  </Sheet>;
}
