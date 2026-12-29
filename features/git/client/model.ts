import { rankOf, type GitChange, type GitDiffFile, type GitStatus } from "../shared";
import { monthDay } from "../../../core/shared/dates";
import { t } from "../../../core/shared/words";

export type DiffLine = { kind: "add" | "del" | "same" | "hunk" | "note"; old?: number; now?: number; text: string };

export function parsePatch(patch: string): DiffLine[] {
  if (!patch) return [];
  let old = 0, now = 0;
  return patch.split("\n").map((line): DiffLine => {
    const hunk = /^@@+ -(\d+)(?:,\d+)?(?: -\d+(?:,\d+)?)* \+(\d+)(?:,\d+)? @@+ ?(.*)$/.exec(line);
    if (hunk) {
      old = Number(hunk[1]);
      now = Number(hunk[2]);
      // A deleted file has no lines any more, so it tells where they were.
      return { kind: "hunk", text: hunk[3], now: now || old };
    }
    const text = line.slice(1).replace(/\t/g, "    ");
    if (line[0] === "+") return { kind: "add", now: now++, text };
    if (line[0] === "-") return { kind: "del", old: old++, text };
    if (line[0] === "\\") return { kind: "note", text: t("No newline at end of file") };
    return { kind: "same", old: old++, now: now++, text };
  });
}

const pad = (value: number) => String(value).padStart(2, "0");
export function when(at: number, now = Date.now()): string {
  const minutes = Math.floor((now - at) / 60_000), date = new Date(at), today = new Date(now);
  if (minutes < 1) return t("Just now");
  if (minutes < 60) return t("{0}m ago", minutes);
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (date.toDateString() === today.toDateString()) return t("Today {0}", time);
  if (date.toDateString() === new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1).toDateString()) return t("Yesterday {0}", time);
  if (date.getFullYear() === today.getFullYear()) return `${monthDay(date)} ${time}`;
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
export function fullTime(at: number): string {
  const date = new Date(at);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export const split = (path: string) => {
  const at = path.replace(/\/$/, "").lastIndexOf("/");
  return { name: path.slice(at + 1), folder: at < 0 ? "" : path.slice(0, at) };
};
/** The list of changes with a head over each of its parts. `at` is the place of a change among all of them. */
export type ChangeLine = { head: string; changes: GitChange[]; conflict: boolean } | { change: GitChange; at: number; first: boolean; last: boolean };
export function changeLines(changes: GitChange[]): ChangeLine[] {
  return [t("Conflict"), t("Changed"), t("New")].flatMap((head, rank): ChangeLine[] => {
    const own = changes.flatMap((change, at) => rankOf(change) === rank ? [{ change, at }] : []);
    return own.length ? [{ head, changes: own.map(({ change }) => change), conflict: !rank }, ...own.map((line, index) => ({ ...line, first: !index, last: index === own.length - 1 }))] : [];
  });
}
/** What lies between the branch and its copy on the remote, and the one thing to do about it. A pull comes first: git refuses a push before it. */
export function syncOf({ remotes, branch, upstream }: GitStatus): { text: string; next?: "pull" | "sync" | "push"; count?: number } {
  // Its name says that already.
  if (!branch) return { text: "" };
  if (!remotes.length) return { text: t("Local repository only") };
  if (!upstream) return { text: t("Not pushed yet"), next: "push" };
  const { ahead, behind } = upstream, text = [behind && t("{0} to pull", behind), ahead && t("{0} to push", ahead)].filter(Boolean).join(" · ");
  return { text: text || t("Up to date"), next: ahead ? behind ? "sync" : "push" : "pull", count: behind || ahead };
}
export const syncLabel = (next: "pull" | "sync" | "push") => next === "pull" ? t("Pull") : next === "sync" ? t("Sync") : t("Push");
export type Staged = "all" | "some" | "none";
export const stagedOfAll = (changes: GitChange[]): Staged => changes.every(change => stagedOf(change) === "all") ? "all" : changes.some(change => stagedOf(change) !== "none") ? "some" : "none";
export const stagedOf = ({ index, work, conflict }: GitChange): Staged => conflict || index === "." ? "none" : work === "." ? "all" : "some";
/** What git calls a change, as one letter: new file, modified, deleted, renamed, conflict. */
export type Letter = "N" | "M" | "D" | "R" | "!";
export function letterOf(change: GitChange): Letter {
  if (change.conflict) return "!";
  // `git add -N` leaves the A in the second place.
  if (/^(?:.[?A]|A[^D])$/.test(change.index + change.work)) return "N";
  if (change.work === "D" || (change.index === "D" && change.work === ".")) return "D";
  return change.from ? "R" : "M";
}
export const letterOfFile = (status: GitDiffFile["status"]) => ({ added: "N", deleted: "D", renamed: "R", modified: "M" } as const)[status];
/** Drops what a commit message only repeats: its first line. */
export const bodyOf = (message: string) => message.split("\n").slice(1).join("\n").trim();
