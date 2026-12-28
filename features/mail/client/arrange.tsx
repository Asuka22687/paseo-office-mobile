import type { PluginTheme, RpcInput, RpcOutput } from "../../../host/contract";
import { Dots, Group, ListRow, type } from "../../../kit/design/look";
import { useRpc } from "../../../host/client";
import { useToast } from "../../../host/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Text } from "react-native";
import { MAIL_BATCH, type MailArrange, mailArrangeRpc } from "../shared";
import { friendlyError } from "../../../kit/rpc-retry";
import { useRecent } from "../../../kit/recent";
import { StatusLine, UndoLine } from "../../../kit/transfers";
import { type FolderRef, FolderPane } from "./folders";
import { forget } from "./handoff";
import { changeInLists, mailKeys, refreshMail } from "./ui";
import { Question } from "../../../kit/design/dialog";
import { Sheet } from "../../../kit/design/sheet";
import { t } from "../../../core/shared/words";

type Item = RpcInput<typeof mailArrangeRpc>["items"][number];
type Done = RpcOutput<typeof mailArrangeRpc>["done"];
type Note = { state: "running" | "done" | "failed"; text: string; percent?: number; back?: { label?: string; run(): void } };

/**
 * Marks, deletes and moves messages. The list shows the result at once and Outlook follows, one request after
 * another, so the next message can be dealt with straight away.
 */
export function useArrange(hostId: string) {
  const call = useRpc(mailArrangeRpc), client = useQueryClient();
  const [note, setNote] = useState<Note | null>(null);
  const queue = useRef(Promise.resolve()), waiting = useRef<Set<string>[]>([]), whole = useRef(false);
  /** What is to be put back once nothing on its way is about the same messages. */
  const failed = useRef<{ ids: Set<string>; putBack(ids: Set<string>): void }[]>([]);

  const perform = async (action: MailArrange, items: Item[], folder?: FolderRef, forever?: boolean) => {
    const { length } = items, to = folder?.name, one = length === 1;
    const [doing, did] = {
      read: [], unread: [],
      delete: [one ? t("Deleting email") : t("Deleting {0} {0|email|emails}", length), forever ? one ? t("Permanently deleted email") : t("Permanently deleted {0} {0|email|emails}", length) : one ? t("Deleted email") : t("Deleted {0} {0|email|emails}", length)],
      move: [one ? t("Moving email to '{0}'", to) : t("Moving {0} {0|email|emails} to '{1}'", length, to), one ? t("Moved email to '{0}'", to) : t("Moved {0} {0|email|emails} to '{1}'", length, to)],
      restore: [one ? t("Restoring email") : t("Restoring {0} {0|item|items}", length), one ? t("Restored email to original folder") : t("Restored {0} {0|email|emails} to original folder", length)],
    }[action];
    const progress = (at: number) => { if (doing) setNote({ state: "running", text: doing, percent: items.length > MAIL_BATCH ? Math.round(at / items.length * 100) : undefined }); };
    const done: Done = [];
    let problem = "", refused = false;
    try {
      for (let at = 0; at < items.length; at += MAIL_BATCH) {
        progress(at);
        const reply = await call({ action, items: items.slice(at, at + MAIL_BATCH), forever, folderId: folder?.id, storeId: folder?.storeId });
        done.push(...reply.done);
        refused ||= reply.reason === "forever";
        problem ||= refused ? t("Delete emails in Deleted Items from that folder.") : reply.reason;
      }
    } catch (error) { problem = friendlyError(error); }
    const left = items.length - done.length;
    const back = action === "restore" ? [] : done.flatMap(({ now, folderId, storeId }) => now ? [{ id: now, folderId, storeId }] : []), undo = back.length ? { run: () => run("restore", back) } : undefined;
    if (left > 0) {
      whole.current = true;
      setNote({ state: "failed", text: one ? t("Couldn't process email. {0}", problem) : t("Couldn't process {1} of {0} {0|email|emails}. {2}", length, left, problem),
        back: undo ?? (refused ? undefined : { label: t("Retry"), run: () => run(action, items, folder, forever) }) });
    } else if (did) setNote({ state: "done", text: did, back: undo });
    return done;
  };

  const run = (action: MailArrange, picked: Item[], folder?: FolderRef, forever?: boolean) => {
    const items = picked.map(({ id, folderId, storeId }) => ({ id, folderId, storeId }));
    const ids = new Set(items.map(item => item.id)), marking = action === "read" || action === "unread", lists = { queryKey: mailKeys.lists(hostId) };
    whole.current ||= !marking || client.isFetching(lists) > 0;
    // A list read before this would bring the messages back as they were.
    void client.cancelQueries(lists);
    const putBack = action !== "restore" && changeInLists(client, hostId, ids, marking ? { unread: action === "unread" } : null);
    // Opening it again asks Outlook, without marking it read right away.
    for (const id of ids) void client.invalidateQueries({ queryKey: mailKeys.message(hostId, id), refetchType: "none" });
    waiting.current.push(ids);
    queue.current = queue.current.then(() => perform(action, items, folder, forever)).then(done => {
      for (const { id } of done) {
        ids.delete(id);
        if (!marking) forget(hostId, id);
        for (const earlier of failed.current) earlier.ids.delete(id);
      }
      if (putBack && ids.size) failed.current.push({ ids, putBack });
      // What goes wrong with one must not keep the next from the PC. The lists are read anew then.
    }).catch(() => { whole.current = true; }).then(() => {
      waiting.current.shift();
      // Undo in reverse order, those that are back already once more: each knows only the places that those before it left.
      if (!failed.current.some(({ ids }) => [...ids].some(id => waiting.current.some(later => later.has(id)))))
        for (const { ids, putBack } of [...failed.current].reverse()) if (ids.size) putBack(ids);
      // The lists are read again once, after the last of them.
      if (waiting.current.length) return;
      failed.current = [];
      void refreshMail(client, hostId, whole.current ? "all" : "unread");
      whole.current = false;
    });
  };
  // A second press comes before the note is gone.
  const undone = useRef<Note | null>(null);
  const undo = () => {
    if (!note?.back || undone.current === note) return;
    undone.current = note;
    setNote(null);
    note.back.run();
  };
  return { run, note, undo, /** What else was done here, and what can follow. */ tell: (text: string, back?: Note["back"]) => setNote({ state: "done", text, back }), dismiss: () => setNote(null) };
}

export function ArrangeNote({ theme, compact, arrange: { note, undo, dismiss } }: { theme: PluginTheme; compact: boolean; arrange: ReturnType<typeof useArrange> }) {
  return note && (note.state === "running" ? <StatusLine theme={theme} compact={compact} state="running" text={note.text} percent={note.percent} dismiss={dismiss} /> :
    <UndoLine theme={theme} compact={compact} text={note.text} failed={note.state === "failed"} undo={note.back && undo} label={note.back?.label} gone={dismiss} />);
}

/** A folder as it was remembered, unless it is none: the PC keeps what it was given without a look at it. */
function remembered(key: string): { key: string; folder: FolderRef }[] {
  try {
    const folder = JSON.parse(key);
    return ["name", "id", "storeId"].every(part => typeof folder?.[part] === "string") && folder.name.trim() ? [{ key, folder }] : [];
  } catch { return []; }
}

/** Asks for the folder to move messages to. The ones used last are a tap away. */
export function MoveTo({ theme, hostId, compact, count, current, close, choose }: {
  theme: PluginTheme; hostId: string; compact: boolean; count: number; current: FolderRef; close(): void; choose(folder: FolderRef): void;
}) {
  const { of, remember } = useRecent(hostId), toast = useToast();
  const take = (folder: FolderRef) => {
    if (folder.kind === "outbox") return toast.error(t("Can't move emails to Outbox"));
    remember({ mailFolders: JSON.stringify(folder) });
    close();
    choose(folder);
  };
  const recent = of("mailFolders").flatMap(remembered).filter(({ folder }) => folder.id !== current.id && folder.kind !== "outbox");
  return <Sheet theme={theme} compact={compact} title={count > 1 ? t("Move {0} {0|email|emails} to?", count) : t("Move to?")} close={close} gap={0}>
      {recent.length > 0 && <>
        <Group compact={compact}>{recent.slice(0, 3).map(({ key, folder }) => <ListRow key={key} theme={theme} compact={compact} title={folder.name} accessibilityLabel={t("Move to {0}", folder.name)} onPress={() => take(folder)}
          end={<Text style={{ color: theme.colors.foregroundMuted, fontSize: type(theme, compact).small }}>{t("Recent")}</Text>} />)}</Group>
        <Dots colors={theme.colors} />
      </>}
      <FolderPane theme={theme} compact={compact} hostId={hostId} current={current} onChoose={take} fixed />
  </Sheet>;
}

/** Only what cannot be taken back is asked first. */
export const DeleteForever = ({ theme, count, close, confirm }: { theme: PluginTheme; count: number; close(): void; confirm(): void }) =>
  <Question theme={theme} compact title={t("Delete permanently?")} text={t("Deleting {0} {0|email|emails} from Deleted Items can't be undone.", count)} close={close} answers={[
    { label: t("Cancel"), onPress: close },
    { label: t("Delete permanently"), tone: "danger", onPress: () => { close(); confirm(); } },
  ]} />;
