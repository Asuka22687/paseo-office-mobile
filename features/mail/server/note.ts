import type { Note } from "../../../core/shared/features";
import { ask } from "../../../core/server/ask";
import { t } from "../../../core/shared/words";

const registry = (key: string) => ask("reg.exe", "query", key);

/** Read from the registry: asking Outlook itself would start it. */
export async function outlookNote(): Promise<Note> {
  const version = /Outlook\.Application\.(\d+)/i.exec(await registry("HKCR\\Outlook.Application\\CurVer"))?.[1];
  if (!version) return { bad: true, text: t("Outlook isn't installed on this PC.") };
  // Before 2013 profiles were kept elsewhere.
  if (+version >= 15 && !/\\Profiles\\./i.test(await registry(`HKCU\\Software\\Microsoft\\Office\\${version}.0\\Outlook\\Profiles`)))
    return { bad: true, text: t("No email account in Outlook. Open Outlook on the PC and add one.") };
  return { bad: false, text: "" };
}
