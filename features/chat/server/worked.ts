import type { PluginHandlerContext } from "../../../host/server";
import { within } from "../../../core/server/reads";
import { slashed } from "../shared/paths";

/** What tools answered, and what was written into files. It names many places nobody worked in. */
const ANSWERS = /^(?:content|output|result|oldString|newString|unifiedDiff|text|error|log)$/;
const ONE = /^[A-Za-z]:[\\/][^\n"<>|*?]{1,400}$/;
/** In a command, also as Git Bash writes a drive: `/c/work`. */
const IN_COMMAND = /(["'])((?:[A-Za-z]:[\\/]|\/[A-Za-z]\/)[^"'\n]+)\1|(?:^|[\s"'=(])((?:[A-Za-z]:[\\/]|\/[A-Za-z]\/)[^\s"'`<>|*?:;,(){}[\]]+)/g;

/** The whole paths that tools were given in these items of a chat, the newest item first. */
export function pathsIn(items: { type: string; detail?: unknown }[]): string[] {
  const found = new Set<string>();
  const read = (value: unknown, depth: number) => {
    if (typeof value === "string") {
      const paths = ONE.test(value) ? [value] : [...value.slice(0, 4000).matchAll(IN_COMMAND)].map(([, , quoted, bare]) => quoted ?? bare);
      for (const path of paths) found.add(slashed(path).replace(/^\/([A-Za-z])\//, (_, drive: string) => drive.toUpperCase() + ":/").replace(/\/+$/, ""));
    } else if (value && typeof value === "object" && depth < 6)
      for (const [key, inner] of Object.entries(value)) if (!ANSWERS.test(key)) read(inner, depth + 1);
  };
  for (const { type, detail } of [...items].reverse()) if (type === "tool_call") read(detail, 0);
  return [...found].slice(0, 200);
}

/** The messages of a chat are drawn at once, and each asks. */
let last: { chat: string; at: number; paths: Promise<string[]> } | undefined;
/** Where the AI has worked lately in a chat, read from what Paseo has kept of it. */
export async function workedIn(paseo: PluginHandlerContext["paseo"], chat = "", ms = 3000): Promise<string[]> {
  if (!chat) return [];
  if (last?.chat !== chat || Date.now() - last.at > 10_000) last = { chat, at: Date.now(),
    paths: paseo.agents.ref(chat).timeline.refetch({ direction: "tail", limit: 200 }).then(({ entries }) => pathsIn(entries.map(entry => entry.item)), () => []) };
  return await within(last.paths, ms) ?? [];
}
