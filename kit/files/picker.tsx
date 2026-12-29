import { folderKeys } from "./keys";
import type { PluginTheme } from "../../host/contract";
import { useRpc } from "../../host/client";
import { FlatList, Icon, TextInput } from "../../host/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import { createRpc, downloadsRpc, type FolderEntry, isServerPath, THIS_PC } from "../../core/shared/folders";
import { useRecent } from "../recent";
import { friendlyError } from "../rpc-retry";
import { Answers } from "../design/dialog";
import { Float, Floating } from "../design/float";
import { blockOf, ink, ListRow, TextButton, type } from "../design/look";
import { Sheet } from "../design/sheet";
import { SearchBox } from "../design/search";
import { ErrorView, fieldStyle, IconButton, LoadingView } from "../design/ui";
import { fileIcon } from "./icons";
import { useListing } from "./listing";
import { displayPath, modified, normalizePath, sortedEntries } from "./model";
import { nativeColors } from "../design/native";
import { Breadcrumbs, PillRow } from "./parts";
import { MoreMatches, SearchStatus, SearchTerms, useFolderSearch } from "./search";
import { t } from "../../core/shared/words";

type Props = {
  theme: PluginTheme; host: string; compact: boolean; title: string; label: string; close(): void;
  /** Where to begin. Otherwise the folder used last, or the desktop. */
  start?: string;
  /** The folder of the chat it is asked beside. */
  project?: string;
  /** The folder the files are in, and those the user has pinned. */
  near?: string; pins?: string[];
  /** What will be made in the chosen folder. It must not be there yet. */
  making?: string;
} & ({ onFolder(path: string): void; onFiles?: undefined } | {
  /** Choose files instead, also by searching. `taken` ones are there already. */
  onFiles(paths: string[]): void; taken: string[]; onFolder?: undefined;
});

/** The one place where every feature asks "which folder?" or "which files?", without leaving the screen behind it. */
export function Picker(props: Props) {
  const { theme, host, compact, title, label, close, making, project, near, pins = [] } = props, files = !!props.onFiles, size = type(theme, compact);
  const colors = useMemo(() => nativeColors(theme), [theme]), client = useQueryClient();
  const list = useListing(host), create = useRpc(createRpc), downloads = useRpc(downloadsRpc);
  const { of, ready, remember } = useRecent(host), places = of("places");
  const [chosen, setPath] = useState(props.start && normalizePath(props.start)), [name, setName] = useState<string | null>(null), /** The downloads: of these the newest is wanted, not a folder. */ [fresh, setFresh] = useState("");
  const [query, setQuery] = useState(""), [selected, setSelected] = useState<string[]>([]);
  // It stays where it began. The PC may tell a moment later of a folder used since, and what is chosen would go there.
  const began = useRef<string>(undefined);
  if (ready && !files) began.current ??= places[0] ?? "~/Desktop";
  const path = chosen ?? began.current;
  const known = useRef<{ home?: string; desktop?: string | null; windows: boolean }>({ windows: true });
  const { data, error, isPending, refetch } = useQuery({ ...list(path ?? "", false, files), enabled: path !== undefined });
  // The folder used last may be deleted, or on a server that is away now.
  useEffect(() => { if (error && !chosen && places.length) setPath("~/Desktop"); }, [error, chosen, places.length]);
  if (data) known.current = { home: data.home, desktop: data.desktop, windows: data.platform === "win32" };
  const { home, desktop, windows } = known.current, here = data?.path ?? path ?? "", virtual = here === THIS_PC || isServerPath(here);
  const typed = files && here !== THIS_PC ? query.trim() : "";
  const search = useFolderSearch({ host, root: here, query: typed, enabled: !!typed && !!here, showHidden: false, sort: "name", descending: false });
  // An answer that comes late does not take the user away from where they went since: the files would go to another folder.
  const moves = useRef(0);
  const make = useMutation({
    mutationFn: async () => ({ from: moves.current, made: await create({ path: here, name: name!.trim() }) }), retry: false,
    onSuccess: ({ from, made }) => { void client.invalidateQueries({ queryKey: folderKeys.listings(host) }); if (from === moves.current) go(made); },
  });
  const goDownloads = () => {
    const from = moves.current;
    void downloads({}).then(path => { setFresh(path); if (from === moves.current) go(path); }, () => setPath(now => now ?? "~/Desktop"));
  };
  // What is attached was mostly just brought: the newest of the downloads.
  useEffect(() => { if (files && !chosen) goDownloads(); }, []);
  const go = (next: string) => {
    moves.current++;
    setName(null);
    setQuery("");
    make.reset();
    setPath(next);
  };
  const save = () => { if (name?.trim() && !make.isPending) make.mutate(); };
  const listed = useMemo(() => {
    if (!data) return [];
    // This PC keeps the PC's own order: drives first, then network folders.
    const entries = data.path === THIS_PC ? data.entries : sortedEntries(data, files && data.path === fresh ? "modified" : "name");
    return files ? entries : entries.filter(entry => entry.kind === "directory");
  }, [data, files, fresh]);
  const rows: (FolderEntry & { directory?: string })[] = typed ? search.data?.matches ?? [] : listed;
  const taken = !!making && !!data?.entries.some(entry => entry.name.toLowerCase() === making.toLowerCase());
  const shown = displayPath(here, home, windows).replace(/(.)[\\/]$/, "$1");
  const choose = () => {
    if (props.onFiles) props.onFiles(selected);
    else { remember({ places: here }); props.onFolder(here); }
    close();
  };
  const pill = (icon: string, label: string, onPress: () => void, to?: string | null, disabled = false) =>
    <TextButton key={to ?? label} theme={theme} icon={icon} label={label} strong on={!!to && to === here} disabled={disabled} onPress={onPress} />;
  const problem = make.error ?? (data ? null : error), named = [project, near, desktop], kept = pins.filter(pin => !named.includes(pin));
  return <Sheet theme={theme} compact={compact} title={title} close={close} height={Infinity} gap={0}>
      <PillRow>
        {pill("ArrowUp", t("Up"), () => data?.parent && go(data.parent), null, !data?.parent)}
        {near && near !== project && pill("FolderOpen", t("Current folder"), () => go(near), near)}
        {pill("HardDrive", windows ? t("This PC##2") : t("Root"), () => go(windows ? THIS_PC : "/"), windows ? THIS_PC : "/")}
        {project && pill("FolderOpenDot", t("Project"), () => go(project), project)}
        {pill("Monitor", t("Desktop"), () => go(desktop ?? "~/Desktop"), desktop)}
        {pill("Download", t("Downloads"), goDownloads, fresh)}
        {kept.map(pin => pill("Pin", pin.split("/").pop() || pin, () => go(pin), pin))}
        {places.filter(place => ![here, ...named, ...kept].includes(place)).slice(0, 5).map(place => pill("History", place.split("/").pop() || place, () => go(place), place))}
      </PillRow>
      {!!here && <View style={{ flexDirection: "row", marginBottom: compact ? 8 : 0, paddingHorizontal: compact ? 20 : 0 }}>
        <Breadcrumbs root={here} home={home} windows={windows} colors={colors} compact={compact} onOpen={next => { if (next !== here) go(next); }} /></View>}
      {files && <View style={{ flexDirection: "row", paddingHorizontal: 12, paddingTop: compact ? 0 : 8 }}>
        <SearchBox theme={theme} compact={compact} value={query} onChangeText={setQuery} label={t("Search files")} hint={here === THIS_PC ? t("Select a drive first") : t("Search")} editable={here !== THIS_PC} />
      </View>}
      {name !== null && <View style={{ flexDirection: "row", gap: 6, paddingHorizontal: compact ? 20 : 12, paddingTop: compact ? 0 : 8 }}>
        <TextInput value={name} onChangeText={setName} onSubmitEditing={save} autoFocus selectTextOnFocus accessibilityLabel={t("New folder name")} placeholder={t("New folder name")}
          placeholderTextColor={colors.foregroundMuted} autoCorrect={false} autoCapitalize="none" returnKeyType="done" style={{ ...fieldStyle(theme, compact), flex: 1, minWidth: 0 }} />
        <IconButton theme={theme} compact showLabel icon="Check" label={t("Create")} tone="accent" disabled={!name.trim() || make.isPending} onPress={save} />
      </View>}
      {typed ? <><SearchStatus search={search} colors={colors} compact={compact} /><SearchTerms search={search} colors={colors} /></> : null}
      {!!problem && !!data && <Text style={{ paddingHorizontal: 12, paddingTop: 6, color: colors.statusDanger, fontSize: size.text }}>{friendlyError(problem)}</Text>}
      <View style={{ flex: 1, marginTop: 6 }}>
        {error && !data ? <ErrorView theme={theme} icon="FolderX" message={friendlyError(error)} onRetry={() => void refetch()} />
          : typed && search.error && !search.data ? <ErrorView theme={theme} icon="FolderX" message={friendlyError(search.error)} onRetry={search.retry} />
          : isPending || typed && !search.data ? <LoadingView theme={theme} />
          : <Floating key={here + (typed ? "?" : "")} theme={theme} compact={compact} sheet list={"picker|" + here}><Float>{({ list }) => <FlatList {...list} style={{ flex: 1 }} data={rows} keyExtractor={entry => entry.path} keyboardShouldPersistTaps="handled" initialNumToRender={15}
            ListFooterComponent={typed ? <MoreMatches search={search} colors={colors} /> : null}
            ListEmptyComponent={<Text style={{ padding: 20, textAlign: "center", fontSize: size.text, color: colors.foregroundMuted }}>
              {typed ? t("Not found in folders searched so far") : files ? t("This folder is empty") : t("No subfolders")}</Text>}
            renderItem={({ item, index }) => {
              const folder = item.kind === "directory", added = files && !folder && "taken" in props && props.taken.includes(item.path), checked = added || selected.includes(item.path);
              return <ListRow line={index < rows.length - 1 && 50} style={{ marginHorizontal: blockOf(compact).edge, marginBottom: blockOf(compact).gap }} theme={theme} compact={compact} accessibilityRole={folder ? "button" : "checkbox"} aria-checked={checked} disabled={added}
                onPress={() => folder ? go(item.path) : setSelected(now => now.includes(item.path) ? now.filter(other => other !== item.path) : [...now, item.path])}
                icon={folder ? <Icon name={here === THIS_PC ? "HardDrive" : virtual ? "Network" : "Folder"} size={compact ? 22 : 18} color={ink(colors)} /> : <Icon icon={fileIcon(item.name)} size={compact ? 22 : 18} />}
                title={item.name} lines={2}
                detail={item.directory ? <Text numberOfLines={1} ellipsizeMode="head" style={{ fontSize: size.small, color: colors.foregroundMuted }}>{item.directory}</Text> : files && !folder && item.modifiedAt ? modified(item.modifiedAt) : undefined}
                end={added ? <Text style={{ fontSize: size.small, color: colors.foregroundMuted }}>{t("Attached")}</Text> :
                  <Icon name={folder ? "ChevronRight" : checked ? "CircleCheckBig" : "Circle"} size={folder ? 16 : 20} color={checked ? ink(colors) : colors.foregroundMuted} />} />;
            }} />}</Float></Floating>}
      </View>
      <View style={{ gap: 8, paddingHorizontal: blockOf(compact).edge + 2, paddingVertical: 8 }}>
        {(files ? selected.length > 0 : virtual || !!making) && <Text numberOfLines={2} ellipsizeMode="middle" style={{ fontSize: size.text, color: taken ? colors.statusDanger : colors.foregroundMuted }}>
          {files ? selected.length ? t("{0} selected · {1}", selected.length, selected.map(item => item.split("/").pop()).join(", ")) : ""
            : virtual ? t("Choose a drive or folder") : taken ? t("A folder with that name already exists · {0}", making) : t("New folder · {0}{1}{2}", shown, windows ? "\\" : "/", making)}</Text>}
        {(!files || selected.length > 0) && <Answers theme={theme} compact={compact} answers={[!files && { label: t("New folder"), disabled: !data || virtual, onPress: () => { make.reset(); setName(name === null ? t("New folder") : null); } },
          { label: files && selected.length ? t("{1} {0}", selected.length, label) : label, tone: "accent", disabled: files ? !selected.length : !data || virtual || taken || name !== null, onPress: choose }]} />}
      </View>
  </Sheet>;
}
