import { useState } from "react";
import { useToast } from "../../../host/ui";
import { Question } from "../../../kit/design/dialog";
import { friendlyError } from "../../../kit/rpc-retry";
import { type Project, projectQuestion, type Section, type Space } from "./model";
import type { Hands } from "./paseo";
import type { Look } from "./rows";
import { t } from "../../../core/shared/words";

/** A project that is to leave the list, on each PC that has it. */
export type Leaving = Pick<Section, "key" | "title" | "projects">;
/** One that is still there. `why` it was kept, and whether its PC would let it go after all and lose what that says. */
interface Left { project: Project; why?: string; lost?: boolean }

/** Asks whether a project should leave the list, and has the PCs that are there do it. */
export function RemoveProject({ look: { colors, compact }, leaving: { title, projects }, spaces, online, nameOf, hands, close, removed }: {
  look: Look; leaving: Leaving; /** All there are, also those that stand elsewhere in the list. */ spaces: Space[];
  online(host: string): boolean; /** The name of a PC, where there are several. */ nameOf(host: string): string | undefined; hands: Hands; close(): void; removed(): void;
}) {
  const toast = useToast(), [left, setLeft] = useState<Left[]>(projects.map(project => ({ project }))), [busy, setBusy] = useState(false);
  const kept = left.filter(({ why }) => why), there = left.filter(({ project }) => online(project.host)), able = kept.length ? there.filter(({ lost }) => lost) : there;
  const names = (some: Left[]) => [...new Set(some.map(({ project }) => nameOf(project.host)))].filter(Boolean).join(", "), away = names(left.filter(one => !there.includes(one)));

  async function remove() {
    setBusy(true);
    const answers = await Promise.all(able.map(async ({ project, why: told }): Promise<Left> => {
      try {
        // By force only while nothing else would be lost than what was said.
        let lost = await hands.removeProject(project, false);
        if (told && lost.join(", ") === told) lost = await hands.removeProject(project, true);
        return { project, why: lost.join(", "), lost: lost.length > 0 };
      } catch (error) { return { project, why: friendlyError(error) }; }
    }));
    const next = left.flatMap(one => answers.find(({ project }) => project === one.project) ?? one).filter(one => able.every(({ project }) => project !== one.project) || one.why);
    setBusy(false);
    if (next.some(({ why }) => why)) return setLeft(next);
    toast.show(t("Removed ‘{0}’ from list", title));
    if (!next.length) removed();
    close();
  }
  const where = names(able), staying = away && t("Still on {0}. Remove it once connected.", away);
  const text = busy ? t("Removing…") : kept.length ? kept.map(({ project, why }) => (projects.length > 1 ? nameOf(project.host) + ": " : "") + why).join("\n")
    : [`‘${title}’${where && ` · ${where}`}`, able.length > 0 && projectQuestion(spaces.filter(({ project }) => able.some(one => one.project.key === project?.key))), staying].filter(Boolean).join("\n");
  return <Question theme={colors.theme} compact={compact} close={close} text={text}
    title={!able.length ? kept.length ? t("Couldn't remove") : t("Can't remove right now") : kept.length ? t("Remove anyway?") : t("Remove from list?")}
    answers={busy ? [] : [{ label: able.length ? t("Cancel") : t("Close"), onPress: close }, ...able.length ? [{ label: kept.length ? t("Remove anyway") : t("Remove"), tone: "danger" as const, onPress: () => void remove() }] : []]} />;
}
