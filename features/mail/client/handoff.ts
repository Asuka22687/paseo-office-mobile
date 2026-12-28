import { useEffect, useRef } from "react";
import { AppState, Platform } from "react-native";
import type { RpcInput, RpcOutput } from "../../../host/contract";
import { joinRecipients, type mailAwayRpc, type mailGetRpc, splitRecipients, untouched } from "../shared";
import type { ComposeTarget, Draft } from "./compose";

/** The unfinished mails, the last written at the end. A look at a chat takes the whole mail screen away. In memory only. */
export const drafts = new Map<string, Draft>();
export const mailId = (host: string, { key }: ComposeTarget) => host + "|" + key;
/** What there is to go on with on a PC. */
export const unfinished = (host: string) => [...drafts.values()].filter(draft => draft.host === host).at(-1)?.target ?? null;

/** Those on their way to Outlook, as they went. */
export const sending = new Map<string, Draft>();

/** Those that were closed since the app was opened, by what they are called among the drafts of Outlook. */
const closed = new Map<string, Draft>();
/** The form of the draft `id` as Outlook has it. */
export const savedAs = (id: string) => closed.get(id);
/** What a form was saved as. Another screen may have gone on writing it, and goes on from there. */
const became = new Map<string, NonNullable<ComposeTarget["draft"]>>();
export const draftOf = (id: string, { draft }: ComposeTarget) => became.get(id) ?? draft;
/** What is written in the form `id`, as the PC takes it. */
export const mailOf = (id: string, { target, mail: { to, cc, bcc, ...mail }, policy, files }: Draft) => ({ ...mail, to: splitRecipients(to), cc: splitRecipients(cc), bcc: splitRecipients(bcc),
  policy: policy?.id, attachments: files, replyTo: target.source, replaces: draftOf(id, target), request: id });
/** The form `id` is over: what was written in it is the draft `saved` now, or on its way, and the draft it went on from is no more. */
export function settle(id: string, saved?: { id: string; changed: string }) {
  told.delete(id);
  const draft = sending.get(id);
  if (!draft) return;
  forget(draft.host, draftOf(id, draft.target)?.id ?? "");
  if (!saved) return;
  became.set(id, saved);
  closed.set(mailId(draft.host, { key: saved.id }), { ...draft, target: { source: draft.target.source, key: saved.id, draft: saved } });
}
/** Only what was written here, and not one that was `changed` on the PC since. */
export function canGoOn(host: string, id: string, changed?: string) {
  const saved = closed.get(mailId(host, { key: id }))?.target.draft;
  return !!saved && untouched(saved.changed, changed);
}
/** The PC remembers what a draft was written as, also when it was in another run of the app or on another device. Its label is chosen again. */
export function learn(host: string, { id, draft: changed, form }: Pick<RpcOutput<typeof mailGetRpc>, "id" | "draft" | "form">) {
  const key = mailId(host, { key: id });
  if (!form || !changed || closed.has(key)) return;
  const { to, cc, bcc, subject, text, replyTo: source } = form, mail = { to: joinRecipients(to), cc: joinRecipients(cc), bcc: joinRecipients(bcc), subject, text };
  closed.set(key, { host, target: { source, key: id, draft: { id, changed } }, given: mail, mail, files: form.attachments ?? [], policy: null, prepared: source && { to: [], cc: [], subject, attachments: 0 }, refused: "" });
}
/** It was thrown away, or moved. */
export const forget = (host: string, id: string) => { closed.delete(mailId(host, { key: id })); };
/** The draft that an answer to that mail became when it was closed, which may still be on its way. Nothing if `look` finds that Outlook does not have it as it was left. */
export async function leftAnswer(host: string, { id, mode }: NonNullable<ComposeTarget["source"]>, look: (id: string) => Promise<{ draft?: string }>) {
  const same = ({ host: on, target: { source } }: Draft) => on === host && source?.id === id && source.mode === mode;
  while ([...sending.values()].some(same)) await new Promise(resolve => setTimeout(resolve, 100));
  const left = [...closed.values()].filter(same).at(-1)?.target.draft?.id;
  return left && await look(left).then(({ draft }) => canGoOn(host, left, draft), () => false) ? left : "";
}
/** Asked for twice, or while it is on its way, it is the same form. */
export function goOn(host: string, id: string) {
  const form = mailId(host, { key: id }), open = drafts.get(form) ?? sending.get(form), draft = open ?? closed.get(form);
  if (draft && !open) drafts.set(form, draft);
  return draft?.target ?? null;
}

/** The forms that the PC has heard of, and may have among the drafts of Outlook since. */
export const told = new Set<string>();
/** Tells the PC what is being written when the app of a phone leaves the screen, as the phone may end it there, and when it is back. */
export function tellAway(tell: (form: RpcInput<typeof mailAwayRpc>) => Promise<unknown>) {
  if (Platform.OS === "web") return;
  const say = (form: RpcInput<typeof mailAwayRpc>) => { tell(form).catch(() => undefined); };
  const watch = AppState.addEventListener("change", state => {
    if (state === "active") for (const request of told) say({ request });
    if (state !== "background") return;
    // What is on its way may be refused.
    const open = new Map([...sending, ...drafts]);
    for (const request of told) if (!open.has(request)) {
      told.delete(request);
      say({ request, over: true });
    }
    for (const [request, draft] of open) {
      const mail = mailOf(request, draft), saved = savedAs(request);
      if (draft.refused || saved && !told.has(request) && JSON.stringify(mailOf(request, saved)) === JSON.stringify(mail)) continue;
      told.add(request);
      say({ request, mail });
    }
  });
  return () => watch.remove();
}

// One screen of a PC can be opened over another of the same PC or beside it, and both show its unfinished mail.
interface Form { close(): void; /** Another one has gone on writing it. */ follow(): void }
const forms = new Map<string, Set<{ current: Form }>>();
/** What is written in one of the forms that show the same mail shows in all of them, and only one sends it. When it is sent or given up in one, all of them close. */
export function useSameMail(id: string, form: Form) {
  const own = useRef(form), all = () => [...forms.get(id) ?? []];
  own.current = form;
  useEffect(() => {
    const same = forms.get(id) ?? new Set();
    forms.set(id, same.add(own));
    return () => { same.delete(own); if (!same.size) forms.delete(id); };
  }, [id]);
  return {
    wrote(next?: Draft) {
      if (!drafts.delete(id) && !next) return;
      if (next) drafts.set(id, next);
      for (const each of all()) if (each !== own) each.current.follow();
    },
    begin: (draft: Draft) => !sending.has(id) && !!sending.set(id, draft),
    failed: () => { sending.delete(id); },
    done() { sending.delete(id); for (const { current } of all()) current.close(); },
  };
}

// Files picked in the folder tab on their way into a mail. The mail screen may not be open yet.
const waiting = new Map<string, string[]>();
const listeners = new Set<() => void>();
/** Given none, the screen shows a mail that could not be sent: it may have been left and opened again while that was on its way. */
export function giveFiles(host: string, paths: string[]) {
  waiting.set(host, [...waiting.get(host) ?? [], ...paths]);
  listeners.forEach(listener => listener());
}

/** Hands the files to the mail screen the user sees. */
export function useGivenFiles(host: string, active: boolean, take: (paths: string[]) => void) {
  useEffect(() => {
    if (!active) return;
    const look = () => {
      const paths = waiting.get(host);
      waiting.delete(host);
      if (paths) take(paths);
    };
    look();
    listeners.add(look);
    return () => void listeners.delete(look);
  }, [host, active]);
}
