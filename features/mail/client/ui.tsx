import type { PluginTheme } from "../../../host/contract";
import type { QueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { PixelRatio, Text, View, type ViewStyle } from "react-native";
import { joinRecipients, MAIL_ROWS, type MailFolder, type MailListItem, type MailPerson, STUCK } from "../shared";
import { Question } from "../../../kit/design/dialog";
import { blockOf, ground, Header, ink, line, reading, type, veil } from "../../../kit/design/look";
import { centeredRow, ErrorView, IconButton } from "../../../kit/design/ui";
import { useFarScreen } from "../../../kit/far-screen";
import { friendlyError } from "../../../kit/rpc-retry";
import { longDay } from "../../../core/shared/dates";
import { t } from "../../../core/shared/words";

export const MAIL_SCREEN = "mail";

/** Query keys, so every part of the mail screen refreshes the same caches. */
export const mailKeys = {
  all: (hostId: string) => ["mail", hostId] as const,
  status: (hostId: string) => ["mail", hostId, "status"] as const,
  folders: (hostId: string) => ["mail", hostId, "folders"] as const,
  layout: (hostId: string) => ["mail", hostId, "layout"] as const,
  list: (hostId: string, folderId: string, query: string, unreadOnly: boolean, storeId = "") =>
    ["mail", hostId, "list", unreadOnly, storeId, folderId, query] as const,
  lists: (hostId: string) => ["mail", hostId, "list"] as const,
  message: (hostId: string, id: string) => ["mail", hostId, "message", id] as const,
};

/** Outlook is not asked in the background. What was shown before is there at once, and asked for again if it is older than this. */
export const KEPT = { staleTime: 90_000, gcTime: 1_800_000, refetchOnWindowFocus: false, refetchOnReconnect: false, retry: false } as const;

/** Which messages a page of a list has. */
export interface PageParam { offset: number; limit: number }
interface ListPages {
  pages: { items: MailListItem[]; total: number }[];
  pageParams: PageParam[];
}

/** Pages that were loaded one by one while scrolling, as few large ones: each is asked for on its own again. One stays when nothing is left on them, for what is put back. */
function joinPages(data: ListPages | undefined): ListPages | undefined {
  if (!data || data.pages.length < 2) return;
  const rows = messageRows(data.pages), { limit } = data.pageParams[0], joined: ListPages = { pages: [], pageParams: [] };
  for (let offset = 0; !offset || offset < rows.length; offset += MAIL_ROWS) {
    const items = rows.slice(offset, offset + MAIL_ROWS);
    joined.pages.push({ ...data.pages[0], items });
    joined.pageParams.push({ offset, limit: Math.min(MAIL_ROWS, Math.ceil(items.length / limit || 1) * limit) });
  }
  return joined.pages.length < data.pages.length ? joined : undefined;
}

/**
 * A read-state change shifts Outlook offsets in unread-only lists. Regular lists are patched in place, keeping
 * their scroll position and avoiding another RPC. With `read`, the folder where one message was just read, the
 * PC need not count every folder again.
 */
export function refreshMail(client: QueryClient, host: string, scope: "unread" | "all", read?: string) {
  const lists = scope === "unread" ? [...mailKeys.lists(host), true] : mailKeys.lists(host), folders = mailKeys.folders(host);
  client.setQueriesData<ListPages>({ queryKey: lists }, joinPages);
  const known = client.getQueryData<{ folders: MailFolder[] }>(folders)?.folders;
  const counted = known?.some(folder => folder.id === read);
  if (counted) client.setQueryData(folders, { folders: known!.map(folder => folder.id === read ? { ...folder, unread: Math.max(0, folder.unread - 1) } : folder) });
  return Promise.all([lists, mailKeys.status(host), ...(counted ? [] : [folders])].map(queryKey => client.invalidateQueries({ queryKey })));
}

/** New arrivals between offset-based pages can repeat the previous page's last message. */
export function messageRows(pages?: { items: MailListItem[] }[]) {
  if (!pages?.length) return [];
  if (pages.length === 1) return pages[0].items;
  const seen = new Set<string>();
  const rows: MailListItem[] = [];
  for (const page of pages) for (const item of page.items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    rows.push(item);
  }
  return rows;
}

/**
 * Changes messages in every loaded list, or takes them out, without asking the PC again. Returns a way to
 * put some back as they were: the PC may refuse, and be too far away to ask for the lists. Where that is done once
 * more, as others have come back to their places since, they stay what they have become.
 */
export function changeInLists(queryClient: QueryClient, hostId: string, ids: Set<string>, patch: Partial<MailListItem> | null) {
  const before = queryClient.getQueriesData<ListPages>({ queryKey: mailKeys.lists(hostId) });
  queryClient.setQueriesData<ListPages>({ queryKey: mailKeys.lists(hostId) }, (data) => {
    if (!data) return;
    const same = (item: MailListItem) => patch && (Object.keys(patch) as (keyof MailListItem)[]).every(key => item[key] === patch[key]);
    const pages = data.pages.map(page => {
      if (!page.items.some(item => ids.has(item.id) && !same(item))) return page;
      if (patch) return { ...page, items: page.items.map(item => ids.has(item.id) && !same(item) ? { ...item, ...patch } : item) };
      const items = page.items.filter(item => !ids.has(item.id));
      return { ...page, items, total: page.total - (page.items.length - items.length) };
    });
    // Undefined skips the cache write, including its timestamp and notifications.
    return pages.some((page, i) => page !== data.pages[i]) ? { ...data, pages } : undefined;
  });
  let again = !patch;
  return (back: Set<string>) => { before.forEach(([queryKey, old]) => {
    const rows = messageRows(old?.pages), order = new Map(rows.map((item, i) => [item.id, i])), lost = rows.filter(item => back.has(item.id));
    if (lost.length) queryClient.setQueryData<ListPages>(queryKey, data => {
      if (!data) return;
      const pages = data.pages.map(page => ({ ...page, items: page.items.filter(item => !back.has(item.id)) })), now = new Map(again ? messageRows(data.pages).map(item => [item.id, item]) : []);
      for (const old of lost) {
        const item = now.get(old.id) ?? old;
        const below = (other: MailListItem) => order.get(other.id)! > order.get(item.id)!;
        const { items } = pages.find(page => page.items.some(below)) ?? pages[pages.length - 1], at = items.findIndex(below);
        items.splice(at < 0 ? items.length : at, 0, item);
      }
      return { ...data, pages: pages.map((page, i) => ({ ...page, total: page.total + page.items.length - data.pages[i].items.length })) };
    });
  }); again = true; };
}

const pad = (value: number) => String(value).padStart(2, "0");
const dateOf = (iso: string | null) => {
  const date = new Date(iso ?? NaN);
  return Number.isNaN(date.getTime()) ? undefined : date;
};

/** Today: 14:05. This year: 12/3. Before: 2025.12.3. Under the name of its day yesterday is a time too, and with `full` both are told. */
export function shortDate(iso: string | null, how?: "under" | "full"): string {
  const date = dateOf(iso), now = new Date(), yesterday = new Date();
  if (!date) return "";
  yesterday.setDate(now.getDate() - 1);
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`, today = date.toDateString() === now.toDateString(), before = date.toDateString() === yesterday.toDateString();
  if (how !== "full" && (today || before && how)) return time;
  const parts = [date.getMonth() + 1, date.getDate()], day = today ? t("Today") : before ? t("Yesterday") :
    date.getFullYear() === now.getFullYear() ? parts.join("/") : [date.getFullYear(), ...parts].join(".");
  return how === "full" ? `${day} ${time}` : day;
}

const DAYS = [t("Today"), t("Yesterday"), t("This week"), t("Earlier")];
/** A list with the name of the time over each part of it, or as it is when its messages do not stand newest first. A week begins on Monday. */
export function withDays(items: MailListItem[], now = new Date()): (MailListItem | string)[] {
  const starts = [0, 1, (now.getDay() + 6) % 7].map(days => new Date(now.getFullYear(), now.getMonth(), now.getDate() - days).getTime()), rows: (MailListItem | string)[] = [];
  let last = -1;
  for (const item of items) {
    const at = dateOf(item.received)?.getTime() ?? NaN, day = starts.findIndex(start => at >= start), part = day < 0 ? starts.length : day;
    if (Number.isNaN(at) || part < last) return items;
    if (part > last) rows.push(DAYS[last = part]);
    rows.push(item);
  }
  return rows;
}

/** How much of the list a message and the name of a day take, for the size the user reads. */
export function rowHeights(theme: PluginTheme, compact: boolean) {
  const font = PixelRatio.getFontScale() * reading(theme);
  return { row: compact ? 20 + Math.ceil(60 * font) : 10 + Math.ceil(54 * font), head: 22 + Math.ceil(18 * font) };
}
/** The row that is so far down, and the name of the day it stands under. */
export function rowAt(rows: (MailListItem | string)[], { row, head }: ReturnType<typeof rowHeights>, y: number) {
  let index = 0, day: string | undefined;
  for (let top = 0; index < rows.length; index++) {
    const item = rows[index], named = typeof item === "string";
    if (named && top < y) day = item;
    if ((top += named ? head : row) > y) break;
  }
  return { index: Math.min(index, rows.length - 1), day };
}
/** Where each row is, below `top`: a list that knows opens at once where it was left, however far down, and a hard fling goes on to its end. */
export function rowPlaces(rows: (MailListItem | string)[], { row, head }: ReturnType<typeof rowHeights>, top: number) {
  const heads = rows.flatMap((item, at) => typeof item === "string" ? at : []);
  return (_: unknown, index: number) => ({ length: heads.includes(index) ? head : row, offset: top + index * row + heads.filter(at => at < index).length * (head - row), index });
}

/** The day and the time in full. */
export function longDate(iso: string | null): string {
  const date = dateOf(iso);
  if (!date) return "";
  return longDay(date);
}

export { centeredRow, IconButton };
export { fileSize, ErrorView, LoadingView } from "../../../kit/design/ui";
/** What went wrong with Outlook. Who has only a phone at hand gets to the window that it waits with. */
export function MailError({ theme, hostId, error, onRetry }: { theme: PluginTheme; hostId: string; error: unknown; onRetry(): void }) {
  const message = friendlyError(error), { see } = useFarScreen(hostId);
  return <ErrorView theme={theme} message={message} onRetry={onRetry} actions={[STUCK.test(message) && !!see && { label: t("View remotely"), onPress: see }]} />;
}

/** The top of a page of the mail: as on every page of a phone, and lower on a wide screen. */
export function Top({ theme, compact, before, title, children, ...head }: { theme: PluginTheme; compact: boolean; before: ReactNode; title: string; children: ReactNode } & Pick<Parameters<typeof Header>[0], "middle" | "detail" | "onTitle" | "titleName">) {
  if (compact) return <Header theme={theme} before={before} title={title} {...head}>{children}</Header>;
  return <View style={{ ...line, gap: 4, minHeight: 42, paddingHorizontal: blockOf(false).edge }}>
    {before}
    <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foreground, fontSize: type(theme, false).title, fontWeight: "600" }}>{title}</Text>
    {children}
  </View>;
}

/** The first letter of a name on a ground that stays the same for that name. */
export function Initial({ theme, name, size = 40 }: { theme: PluginTheme; name: string; size?: number }) {
  const { colors } = theme, tones = [colors.statusSuccess, colors.statusWarning, colors.foregroundMuted], sum = [...name].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 997, 0);
  return <View style={{ width: size, height: size, borderRadius: size / 2, alignItems: "center", justifyContent: "center", backgroundColor: ground(tones[sum % tones.length]) }}>
    <Text style={{ color: "#ffffff", fontSize: type(theme, size === 40).name, fontWeight: "600" }}>{[...name.replace(/^[\s"'([<]+/, "")][0]?.toUpperCase() ?? "?"}</Text>
  </View>;
}

/** One field of the form of a mail, above a line. That of the one that is written in has the color for it. */
export const formRow = (theme: PluginTheme, compact: boolean, on: boolean): ViewStyle => ({ marginHorizontal: blockOf(compact).edge, borderBottomWidth: 1, borderColor: on ? ink(theme.colors) : veil(theme.colors.foreground, 0.1) });

export function DiscardChanges({ onKeep, onDiscard, ...props }: { theme: PluginTheme; compact: boolean; title: string; onKeep(): void; onDiscard(): void }) {
  return <Question {...props} text={t("Unsaved changes will be lost.")} close={onKeep} answers={[
    { label: t("Discard"), tone: "danger", onPress: onDiscard },
    { label: t("Keep editing"), tone: "accent", onPress: onKeep },
  ]} />;
}

/** What goes in a recipient field: addresses where known, names otherwise. */
export const recipientText = (people: MailPerson[]) => joinRecipients(people.map(({ name, address }) => /@/.test(address) ? address : name));
