import { useRpc } from "../../../host/client";
import { FlatList, Icon } from "../../../host/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, PixelRatio, type NativeScrollEvent, type NativeSyntheticEvent, Text, View } from "react-native";
import { Pressable } from "../../../kit/design/press";
import { gitDiffRpc, hubDiffRpc, OPEN_FILES, type GitDiffFile } from "../shared";
import { ink, ROW, TOUCH, type } from "../../../kit/design/look";
import { Between, useFloat } from "../../../kit/design/float";
import { withRetry } from "../../../kit/rpc-retry";
import { useStable } from "../../../kit/use-stable";
import type { MenuItem, Pressed } from "../../../kit/design/menu-state";
import { letterOfFile, parsePatch, split, type DiffLine, type Letter } from "./model";
import { Change, Chip, Count, FileName, MONO, Note, Row, Say, tint, Waiting, useGit, usePull, type Colors } from "./ui";
import { t } from "../../../core/shared/words";

type Entry = { key: string; file: GitDiffFile } & ({ kind: "file"; open: boolean } | { kind: "line"; line: DiffLine } | { kind: "more" | "text"; text: string });

/**
 * Everything one commit changed, or with no hash everything not committed yet, as one list. `path`
 * limits it to a file. A commit on GitHub is of the repository `hub`, which may not be on this PC. `header` scrolls along above it, and `stage` stands over a file that is alone on its page.
 */
export function DiffView({ hub, hash, path, from, header, stage, fileMenu, version = "" }: {
  hub?: string; hash?: string; path?: string; from?: string; header?(message: string): ReactNode; stage?: ReactNode; version?: string;
  fileMenu?(file: GitDiffFile): MenuItem[][];
}) {
  const git = useGit(), { host, status, colors, wide, menu, compact, theme } = git, size = type(theme, compact);
  const root = hub ?? status!.root, own = useRpc(gitDiffRpc), away = useRpc(hubDiffRpc), client = useQueryClient();
  const read = (path?: string, from?: string, all?: boolean) => hub ? away({ name: hub, hash: hash!, path }) : own({ root, hash, path, from, ...(all ? { all } : {}) });
  const [all, setAll] = useState(false);
  const key = ["git-diff", host, root, hash ?? "work", path ?? "", version, all];
  const query = useQuery({
    queryKey: key, queryFn: () => withRetry(() => read(path, from, all)),
    // A commit never changes. What is not committed can at any moment.
    staleTime: hash ? Infinity : 0, gcTime: 120_000, retry: false,
    placeholderData: (previous, query) => query?.queryKey[3] === (hash ?? "work") && query.queryKey[4] === (path ?? "") && query.queryKey[2] === root ? previous : undefined,
  }), { data, error, isFetching, isPlaceholderData, dataUpdatedAt } = query, pull = usePull(query.refetch);
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const [whole, setWhole] = useState<Record<string, GitDiffFile | "loading">>({});
  const files = data?.files;
  const opened = (file: GitDiffFile) => toggled[file.path] ?? (files!.length <= OPEN_FILES);
  const rows = useMemo(() => (files ?? []).flatMap((item): Entry[] => {
    const more = whole[item.path], file = more && more !== "loading" ? more : item, open = opened(item);
    // A file taken out of git but still there is in the list twice, as deleted and as added.
    const key = item.status + item.path, head: Entry = { key, kind: "file", file, open };
    if (!open) return [head];
    const note = (kind: "more" | "text", text: string): Entry[] => [head, { key: key + "\0", kind, file, text }];
    if (file.binary) return note("text", t("Binary file (no diff)"));
    if (file.truncated) return note("more", more === "loading" || (all && isPlaceholderData) ? t("Loading…") : more ? t("Too long to display") : t("Large diff · Tap to view"));
    if (!file.patch) return note("text", { renamed: t("Renamed only"), modified: t("No content changes (line endings or mode)"), added: t("Empty file"), deleted: t("Was an empty file") }[file.status]);
    return [head, ...parsePatch(file.patch).map((line, i): Entry => ({ key: key + "\0" + i, kind: "line", file, line }))];
  }), [files, toggled, whole, all, isPlaceholderData]);

  const digits = useMemo(() => Math.max(2, String(rows.reduce((most, row) => row.kind === "line" ? Math.max(most, row.line.old ?? 0, row.line.now ?? 0) : most, 0)).length), [rows]);
  const setFile = (name: string, value?: GitDiffFile | "loading") => setWhole(({ [name]: _, ...rest }) => value ? { ...rest, [name]: value } : rest);
  const reads = useRef<Record<string, number>>({});
  const readWhole = ({ path: name, from }: GitDiffFile, missing?: GitDiffFile) => {
    const turn = reads.current[name] = (reads.current[name] ?? 0) + 1;
    // The one asked for last counts, whichever comes last.
    const show = (value?: GitDiffFile) => { if (reads.current[name] === turn) setFile(name, value); };
    void client.fetchQuery({ queryKey: ["git-diff", host, root, hash ?? "work", name, version], queryFn: () => read(name, from), staleTime: hash ? Infinity : 0 })
      .then(result => show(result.files.find(item => item.path === name) ?? missing), () => show());
  };
  const expand = (file: GitDiffFile) => {
    if (whole[file.path]) return;
    setFile(file.path, "loading");
    readWhole(file, { ...file, truncated: true });
  };
  // What is not committed goes on changing. A file shown in full, or on its way, is read again with the list, and stays as it is until then.
  const readAt = useRef(0);
  useEffect(() => {
    if (hash || !dataUpdatedAt || isPlaceholderData) return;
    if (readAt.current && readAt.current !== dataUpdatedAt) Object.keys(whole).forEach(name => readWhole(files!.find(({ path }) => path === name) ?? { path: name } as GitDiffFile));
    readAt.current = dataUpdatedAt;
  }, [dataUpdatedAt, isPlaceholderData]);
  // The file whose lines are at the top. Its name is seen as long as its head is, and that of a page of its own as long as the page's is.
  const above = useRef(0), at = useRef(0), here = useRef(""), onSeen = useStable(({ viewableItems: [first] }: { viewableItems: { item: Entry }[] }) => { here.current = !first || first.item.kind === "file" ? "" : split(first.item.file.path).name; });
  const float = useFloat({ onScroll: ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => { at.current = nativeEvent.contentOffset.y; } }, { part: y => y > above.current && !(path && y === at.current) ? here.current : undefined });
  if (error && !data) return <Between><Waiting query={query} /></Between>;
  const additions = files?.reduce((sum, file) => sum + file.additions, 0) ?? 0, deletions = files?.reduce((sum, file) => sum + file.deletions, 0) ?? 0;
  const anyOpen = files?.some(opened);
  return <FlatList {...float.list} onViewableItemsChanged={onSeen}
    style={{ flex: 1 }} data={rows} keyExtractor={row => row.key} initialNumToRender={40} maxToRenderPerBatch={60} windowSize={9} {...(hash ? {} : pull)}
    contentContainerStyle={{ paddingTop: float.top, paddingBottom: 24 + float.bottom }}
    ListHeaderComponent={<View onLayout={({ nativeEvent: { layout } }) => { above.current = layout.height; }}>
      {header?.(data?.message ?? "")}
      {files && files.length > 0 && !path && <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: compact ? 16 : 12, paddingVertical: compact ? 0 : 6 }}>
        <Say bold>{t("{0} {0|file|files}", data!.total)}</Say>
        <Count additions={additions} deletions={deletions} />
        {isFetching && <ActivityIndicator size="small" color={colors.foregroundMuted} />}
        <View style={{ flex: 1 }} />
        <Pressable accessibilityRole="button" hitSlop={8} style={{ minHeight: compact ? TOUCH : undefined, justifyContent: "center" }} onPress={() => {
          setToggled(Object.fromEntries(files.map(file => [file.path, !anyOpen])));
          if (!anyOpen && files.length > OPEN_FILES && !hub) setAll(true);
        }}>
          <Say muted>{anyOpen ? t("Collapse all") : t("Expand all")}</Say>
        </Pressable>
      </View>}
    </View>}
    ListEmptyComponent={data ? <Note icon="FileCheck" text={hash ? t("No files changed in this commit") : t("No changes")} /> : <View style={{ height: 160 }}><Waiting query={query} /></View>}
    ListFooterComponent={data && data.total > data.files.length && !path ? <Note text={t("Too many files; showing first {0}", data.files.length)} /> : null}
    renderItem={({ item }) => item.kind === "line" ? <LineView line={item.line} colors={colors} digits={digits} both={wide} size={size.code} />
      : item.kind === "file" ? <FileHead file={item.file} open={item.open} letter={!hash && status!.changes.some(change => change.conflict && change.path === item.file.path) ? "!" : letterOfFile(item.file.status)} alone={!!path && compact && !wide} stage={stage} onPress={() => {
        setToggled({ ...toggled, [item.file.path]: !item.open });
        // Of many files only the list has come. Opening one brings its lines.
        if (!item.open && item.file.truncated && files!.length > OPEN_FILES) expand(item.file);
      }}
        onMenu={fileMenu && (event => menu(split(item.file.path).name, event, fileMenu(item.file)))} />
      : <Pressable disabled={item.kind === "text"} accessibilityRole={item.kind === "more" ? "button" : undefined} onPress={() => expand(item.file)} style={{ padding: 12, minHeight: compact ? TOUCH : undefined, justifyContent: "center" }}>
        <Say style={{ textAlign: "center", color: item.kind === "more" ? ink(colors) : colors.foregroundMuted }}>{item.text}</Say>
      </Pressable>} />;
}

/** `alone` it is on a page that has its name at the top. */
function FileHead({ file, letter, open, alone, stage, onPress, onMenu }: { file: GitDiffFile; letter: Letter; open: boolean; alone: boolean; stage?: ReactNode; onPress(): void; onMenu?(event: Pressed): void }) {
  const { colors, compact } = useGit(), count = <Count additions={file.additions} deletions={file.deletions} />;
  if (alone) return <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 52, paddingLeft: stage ? 4 : 16, paddingRight: onMenu ? 4 : 16 }}>
    {stage}
    <Change letter={letter} />{count}
    {!stage && <View style={{ flex: 1 }} />}
    {onMenu && <Chip plain icon="EllipsisVertical" name={t("{0} menu", file.path)} onPress={onMenu} />}
  </View>;
  return <View><Row label={file.path} height={compact ? ROW : 32} expanded={open} onPress={onPress} onMenu={onMenu}>
    <View style={{ width: compact ? 40 : 32, marginRight: compact ? -8 : 0, alignItems: "center" }}><Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={colors.foregroundMuted} /></View>
    {!compact && <View style={{ marginRight: 6 }}><Change short letter={letter} /></View>}
    <FileName path={file.path} from={file.from} bold />
    {count}{compact && <Change letter={letter} />}
    {!onMenu && !compact && <View style={{ width: 10 }} />}
  </Row></View>;
}

const LineView = memo(function LineView({ line, colors, digits, both, size }: { line: DiffLine; colors: Colors; digits: number; both: boolean; size: number }) {
  const code = { fontFamily: MONO, fontSize: size, lineHeight: Math.round(size * 1.5) }, wide = size * PixelRatio.getFontScale();
  if (line.kind === "hunk") return <View style={{ flexDirection: "row", gap: 8, paddingHorizontal: 10, paddingVertical: 4, marginTop: 4, backgroundColor: tint(ink(colors), "0a") }}>
    <Text style={{ ...code, color: ink(colors) }}>{t("Line {0}", line.now)}</Text>
    <Text numberOfLines={1} style={{ ...code, flex: 1, color: colors.foregroundMuted }}>{line.text}</Text>
  </View>;
  const color = line.kind === "add" ? colors.statusSuccess : line.kind === "del" ? colors.statusDanger : undefined;
  const number = { ...code, width: digits * wide * 0.61 + 6, textAlign: "right", color: color ?? colors.foregroundMuted } as const;
  return <View style={{ flexDirection: "row", paddingRight: 8, backgroundColor: color ? tint(color, "1f") : "transparent" }}>
    {both && <Text selectable={false} style={number}>{line.old ?? ""}</Text>}
    <Text selectable={false} style={number}>{both ? line.now ?? "" : line.now ?? line.old ?? ""}</Text>
    <Text selectable={false} style={{ ...code, width: wide * 1.5, textAlign: "center", color: color ?? "transparent" }}>{line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}</Text>
    <Text selectable style={{ ...code, flex: 1, color: line.kind === "note" ? colors.foregroundMuted : colors.foreground }}>{line.text || " "}</Text>
  </View>;
});
