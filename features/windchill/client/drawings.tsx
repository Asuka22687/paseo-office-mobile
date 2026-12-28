import { type PluginScreenProps, useRpc } from "../../../host/client";
import { copyText, useToast } from "../../../host/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { jobStopRpc } from "../../../core/shared/folders";
import { type Drawing, DRAWINGS_BATCH, FILE_LIMIT, wcDrawings, wcSave, type WcItem } from "../shared";
import { useAndroidBack } from "../../../kit/back";
import { canShare } from "../../../kit/inside/share";
import { normalizePath } from "../../../kit/files/model";
import { useFileJob } from "../../../kit/jobs";
import { showPage } from "../../../kit/pages";
import { PickBar, PickHeader } from "../../../kit/design/picking";
import { friendlyError, withRetry } from "../../../kit/rpc-retry";
import { useTransfers } from "../../../kit/transfers";
import { fileSize, IconButton } from "../../../kit/design/ui";
import { Answers } from "../../../kit/design/dialog";
import { blockOf, Group, ink, line, ListRow, Tick, type as sizes } from "../../../kit/design/look";
import { Sheet } from "../../../kit/design/sheet";
import { Picker } from "../../../kit/files/picker";
import { type FileAction, useFileActions } from "../../../kit/file-actions";
import { problemText } from "./ui";
import { t } from "../../../core/shared/words";

/** With an `action` they are wanted for that and nothing else, such as a mail. */
type Asked = { action?: FileAction } & ({ items: Pick<WcItem, "key" | "number">[] } | { files: Drawing[] });
const kinds = [
  { id: "pdf", label: t("PDF drawings"), test: /\.pdf$/i },
  { id: "dwg", label: t("DWG drawings"), test: /\.(dwg|dxf)$/i },
  { id: "step", label: "STEP 3D", test: /\.(step|stp)$/i },
];
/** So many files are listed each by itself. More of them stand there by their kind. */
const EACH = 12;
const keyOf = ({ id, file }: Drawing) => JSON.stringify([id, file]);

/** Gets drawings out of Windchill, for one file or many items: into a folder, or for what else can be done with files. */
export function useDrawings(screen: PluginScreenProps & { hidden?: boolean }): { ask(asked: Asked): void; view: ReactNode } {
  const { theme, host, layout, hidden } = screen;
  const save = useRpc(wcSave), transfers = useTransfers(host.id);
  const [asked, ask] = useState<Asked | null>(null), [saving, setSaving] = useState<Drawing[] | null>(null);
  const close = () => { ask(null); setSaving(null); };
  useAndroidBack(!!(asked || saving) && !hidden, close);
  return {
    ask,
    view: hidden ? null : <>
      {asked && <Choice screen={screen} asked={asked} close={close} share={path => void transfers.share(path)} toFolder={files => { ask(null); setSaving(files); }} />}
      {saving && <Picker theme={theme} host={host.id} compact={layout.compact} title={t("Where to save {0}?", saving.length > 1 ? t("{0} {0|file|files}##3", saving.length) : t("this file"))} label={t("Save here")}
        close={() => setSaving(null)} onFolder={to => void transfers.fill(t("{0} {0|file|files}", saving.length), saving.length, to, () => save({ files: saving, to }))} />}
    </>,
  };
}

function Choice({ screen: { theme, host, layout: { compact }, openScreen }, asked, close, share, toFolder }: {
  screen: PluginScreenProps; asked: Asked; close(): void; share(path: string): void; toFolder(files: Drawing[]): void;
}) {
  const c = theme.colors, size = sizes(theme, compact), button = { theme, compact, showLabel: true }, { edge } = blockOf(compact);
  const look = useRpc(wcDrawings), save = useRpc(wcSave), stop = useRpc(jobStopRpc), finish = useFileJob();
  const offered = useFileActions(), actions = asked.action ? [asked.action] : offered;
  const items = "items" in asked ? asked.items : [];
  const [found, setFound] = useState<Drawing[]>("files" in asked ? asked.files : []);
  const [looking, setLooking] = useState(items.length > 0), [round, setRound] = useState(0);
  // Those not looked at yet, and in the end those that could not be read. Another round takes them up again.
  const [left, setLeft] = useState(items), [none, setNone] = useState<string[]>([]);
  /** What is not wanted. All of them are, to begin with. */
  const [out, setOut] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState(""), [percent, setPercent] = useState<number | null>();
  const alive = useRef(true), job = useRef("");
  useEffect(() => {
    alive.current = true;
    // Each effect owns its requests, even when React immediately starts it again.
    let cancelled = false;
    const seen = new Set(found.map(keyOf));
    const batch = async (part: typeof items) => {
      const input = { items: part.map(({ key, number }) => ({ id: key, number })) };
      const lists = await withRetry(() => look(input), { attempts: 3, timeoutMs: 45_000, shouldContinue: () => !cancelled });
      if (cancelled) return;
      // Two items can lead to the same drawing. Deduplicate before queuing React updates.
      const added = lists.flatMap(list => list ?? []).filter(file => {
        const key = keyOf(file);
        return !seen.has(key) && seen.add(key);
      });
      const read = part.filter((_, i) => lists[i]), missing = part.filter((_, i) => lists[i]?.length === 0).map(item => item.number);
      setFound(old => [...old, ...added]);
      setNone(old => [...old, ...missing]);
      setLeft(old => old.filter(item => !read.includes(item)));
    };
    const find = async () => {
      for (let at = 0; at < left.length && !cancelled; at += DRAWINGS_BATCH) await batch(left.slice(at, at + DRAWINGS_BATCH));
    };
    void find().catch(problem => { if (!cancelled) setError(problemText(problem)); }).then(() => { if (!cancelled) setLooking(false); });
    return () => {
      cancelled = true;
      alive.current = false;
      if (job.current) void stop({ id: job.current }).catch(() => {});
    };
  }, [round]);
  const again = () => { setError(""); setLooking(true); setRound(round + 1); };

  const usable = found.filter(file => file.size <= FILE_LIMIT);
  const rows = usable.length <= EACH ? usable.map(file => ({ id: keyOf(file), label: file.name, files: [file] })) : kinds.map(kind => ({ ...kind, files: usable.filter(file => kind.test.test(file.name)) })).filter(({ files }) => files.length);
  const files = usable.filter(file => !out.has(keyOf(file)));
  const preparing = useRef(false), sending = percent !== undefined, ready = files.length > 0 && !looking && !sending;

  const act = async (action: Pick<FileAction, "run">) => {
    if (!ready || preparing.current) return;
    preparing.current = true;
    setError("");
    setPercent(null);
    try {
      const id = await save({ files });
      if (!alive.current) return void stop({ id }).catch(() => {});
      job.current = id;
      const made = await finish(id, value => { if (alive.current) setPercent(value); });
      if (!alive.current) return;
      job.current = "";
      close();
      action.run(made.split("\n"), host.id, page => showPage(host.id, page, openScreen));
    } catch (problem) {
      job.current = "";
      preparing.current = false;
      if (alive.current) { setError(problemText(problem)); setPercent(undefined); }
    }
  };
  const inset = { paddingHorizontal: edge + (compact ? 14 : 10) }, muted = { ...inset, color: c.foregroundMuted, fontSize: size.small }, text = { color: c.foreground, fontSize: size.text };
  const missing = (title: string, numbers: string[], color = c.foregroundMuted) => numbers.length > 0 &&
    <Text selectable style={{ ...muted, color }}>{t("{0} ({1}) · {2}{3}", title, numbers.length, numbers.slice(0, 12).join(", "), numbers.length > 12 ? t(" and more") : "")}</Text>;
  return <Sheet theme={theme} compact={compact} title={asked.action?.label ?? (looking || !files.length ? t("Get drawings") : t("{0} {0|drawing|drawings}", files.length))} close={close}>
      {looking && <View style={{ ...inset, ...line, gap: 8 }}><ActivityIndicator size="small" color={ink(c)} />
        <Text accessibilityLiveRegion="polite" style={text}>{t("Finding drawings · {0}/{1}", items.length - left.length, items.length)}</Text></View>}
      {!looking && rows.length > 0 && <Group compact={compact}>{rows.map(({ id, label, files }) => {
        const picked = files.some(file => !out.has(keyOf(file)));
        return <ListRow key={id} theme={theme} compact={compact} middle title={label} detail={(files.length > 1 ? t("{0} {0|file|files} · ", files.length) : "") + fileSize(files.reduce((sum, file) => sum + file.size, 0))}
          icon={<Tick colors={c} compact={compact} on={picked} />}
          accessibilityRole="checkbox" aria-checked={picked} disabled={sending}
          onPress={() => setOut(old => { const next = new Set(old); for (const key of files.map(keyOf)) if (picked) next.add(key); else next.delete(key); return next; })} />;
      })}</Group>}
      {!looking && !rows.length && !left.length && <Text style={{ ...inset, ...text }}>{t("No PDF, DWG, or STEP files to download.")}</Text>}
      {missing(t("May differ from latest design"), files.filter(file => file.stale).map(file => file.name), c.statusWarning)}
      {!looking && missing(t("No files##2"), none)}
      {!looking && missing(t("Couldn't check"), left.map(item => item.number))}
      {found.length > usable.length && <Text style={muted}>{t("Skipped {0} {0|file|files} over 200 MB.", found.length - usable.length)}</Text>}
      {!!error && <Text selectable style={{ ...inset, ...text, color: c.statusDanger }}>{error}</Text>}
      {!looking && !sending && left.length > 0 && <IconButton {...button} icon="RefreshCw" label={t("Retry")} onPress={again} />}
      {sending && <Text accessibilityLiveRegion="polite" style={{ ...inset, ...text }}>{t("Downloading files{0}", percent !== null ? ` · ${percent}%` : "")}</Text>}
      <View style={{ paddingHorizontal: edge }}><Answers theme={theme} compact={compact} answers={[
        // Android takes one at a time.
        !asked.action && files.length === 1 && canShare() && { label: t("Share"), disabled: !ready, onPress: () => void act({ run: ([path]) => share(normalizePath(path)) }) },
        ...actions.map(action => ({ label: action.label, tone: asked.action ? "accent" as const : undefined, disabled: !ready, onPress: () => void act(action) })),
        !asked.action && { label: t("Save to folder"), tone: "accent", disabled: !ready, onPress: () => toFolder(files) }]} /></View>
  </Sheet>;
}

const nameOf = (item: WcItem) => item.key + "\n" + item.number;
const named = (items: WcItem[]) => items.map(item => [nameOf(item), item] as const);
/** Items picked for something to be done with all of them; null while a tap opens one. Back leaves the picking. `before` is what a list had when it was left. */
export function usePicks(hidden?: boolean, before?: WcItem[] | null) {
  const [picks, setPicks] = useState(() => before ? new Map(named(before)) : null);
  const clear = () => setPicks(null), toggle = (item: WcItem) => setPicks(old => {
    const next = new Map(old);
    if (!next.delete(nameOf(item))) next.set(nameOf(item), item);
    return next;
  });
  useAndroidBack(!!picks && !hidden, clear);
  /** What was picked before a row was held, with that row: whatever the finger leaves again goes back to it. */
  const held = useRef(picks);
  return {
    picks: picks && [...picks.values()], clear, start: () => setPicks(new Map()),
    has: (item: WcItem) => !!picks?.has(nameOf(item)),
    add: (items: WcItem[]) => setPicks(old => new Map([...old ?? [], ...named(items)])),
    toggle,
    hold(item: WcItem) { held.current = picks; toggle(item); },
    /** What a finger was pulled over since. */
    span: (items: WcItem[]) => setPicks(new Map([...held.current ?? [], ...named(items)])),
  };
}

/** The header and the bar that a list has while its items are picked. `all` is what "All" adds. */
export function usePickParts({ theme, layout: { compact } }: PluginScreenProps, { picks, add, clear }: ReturnType<typeof usePicks>, from: string, all: WcItem[], ask: ReturnType<typeof useDrawings>["ask"], onSearch?: () => void) {
  const toast = useToast(), others = useFileActions();
  if (!picks) return {};
  const copy = () => void copyText(picks.map(item => item.number).join("\n"))
    .then(() => toast.show(t("Copied {0} {0|part number|part numbers}", picks.length), { variant: "success" }), e => toast.error(friendlyError(e)));
  const choosing = { theme, count: picks.length, clear, all: all.length ? () => add(all) : undefined };
  return {
    header: compact && <PickHeader {...choosing} from={from} onSearch={onSearch} />,
    bar: <PickBar {...choosing} compact={compact} actions={[
      { icon: "Copy", label: t("Copy part number"), onPress: copy },
      ...others.map(action => ({ icon: action.icon, label: action.short, name: action.label, onPress: () => ask({ items: picks, action }) })),
      { icon: "Download", label: t("Get drawings"), tone: "accent", onPress: () => ask({ items: picks }) },
    ]} />,
  };
}
