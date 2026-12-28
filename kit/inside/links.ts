import { Component, type Context, type ReactNode } from "react";
import { contextOf, type Fiber, looked, placeOf, provider } from "./tree";
import { t } from "../../core/shared/words";

/**
 * How Paseo opens a file link in a message. The whole workspace screen provides it, and Paseo's Markdown
 * asks it. Plugins cannot set it, so it is looked up among the parents of a message by its shape.
 * Without it the message shows its paths as buttons instead.
 */
type LinkTarget = { raw: string; path: string; lineStart?: number; lineEnd?: number };
export type OpenLink = (target: LinkTarget, disposition: string) => void;
type Settings = { onOpenWorkspaceFile?: OpenLink };
type Suggest = (input: { query: string; cwd: string }) => Promise<{ entries: { path: string; kind: string }[]; error: string | null }>;
export type LinkEnvironment = { configRef: { readonly current: Settings }; getDirectorySuggestions: Suggest };

const isEnvironment = (value: Partial<LinkEnvironment>) => typeof value.getDirectorySuggestions === "function" && typeof value.configRef?.current?.onOpenWorkspaceFile === "function";
export const linkContext = (from: Fiber | null | undefined) => contextOf<LinkEnvironment | null>(provider(from, isEnvironment));

/** Hands its children the context, when this Paseo has it. */
export class LinkContext extends Component<{ children(context: Context<LinkEnvironment | null> | undefined): ReactNode }> {
  private found?: { context: Context<LinkEnvironment | null> | undefined };
  render() {
    if (!this.found) {
      let context: Context<LinkEnvironment | null> | undefined;
      try { context = linkContext(placeOf(this)); } catch { /* As in a Paseo without it. */ }
      this.found = { context };
      looked(t("Chat links"), !!context);
    }
    return this.props.children(this.found.context);
  }
}

/** `path` as seen from `folder`, or as it is on another drive. */
function seenFrom(folder: string, path: string): string {
  const from = folder.replace(/\\/g, "/").replace(/\/+$/, "").split("/"), to = path.split("/");
  let same = 0;
  while (same < from.length && from[same].toLowerCase() === to[same]?.toLowerCase()) same++;
  return same ? [...from.slice(same).fill(".."), ...to.slice(same)].join("/") : path;
}
/** Whether Paseo made this path of a file that `find` found somewhere else: it puts the folder of the chat before every answer. */
export const isElsewhere = (path: string) => /.\/(?:\.\.|[A-Za-z]:)\//.test(path);

/**
 * The same environment, but for who opens a link, and with `find` for the names that Paseo does not find: it looks for them only below
 * the folder of the chat. Paseo compares it by identity, so it only changes when Paseo's does.
 */
export function openingWith(environment: LinkEnvironment, open: OpenLink, find: (name: string) => Promise<string | undefined>): LinkEnvironment {
  let from: Settings | undefined, made: Settings = {};
  const getDirectorySuggestions: Suggest = async input => {
    const theirs = await Promise.resolve(environment.getDirectorySuggestions(input)).catch(() => null);
    if (theirs && !theirs.error && theirs.entries.some(entry => entry.kind === "file")) return theirs;
    const path = await find(input.query);
    return { entries: path ? [{ path: seenFrom(input.cwd, path), kind: "file" }] : [], error: null };
  };
  return { ...environment, getDirectorySuggestions, configRef: { get current() {
    const now = environment.configRef.current;
    if (now !== from) { from = now; made = { ...now, onOpenWorkspaceFile: open }; }
    return made;
  } } };
}
