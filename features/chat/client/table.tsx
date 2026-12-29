import type { PluginTheme } from "../../../host/contract";
import { copyText, Markdown, useToast } from "../../../host/ui";
import { useMemo, useState } from "react";
import { View } from "react-native";
import { Page } from "../../../kit/page";
import { line, TextButton } from "../../../kit/design/look";
import { canCopyPicture, copyPicture } from "../../../kit/inside/pictures";
import { copyPage, webStyle } from "../../../kit/web";
import { tablePictureHtml } from "../frames/table-picture.generated";
import { partsOf, tabbed, type Table, tableHtml } from "../shared/tables";
import { t } from "../../../core/shared/words";

/** A picture is there in a moment. One whose page never says anything is given up. */
const LATE_MS = 10_000;
/** What the user marks and copies in a message is without our buttons: Paseo leaves out what says this of itself. */
const NOT_SAID = { dataSet: { paseoMarkdownIgnore: "true" } } as object;
const UNSEEN = { position: "absolute", width: 1, height: 1, opacity: 0, overflow: "hidden" } as const;

function TableView({ table, theme, compact }: { table: Table; theme: PluginTheme; compact: boolean }) {
  const toast = useToast(), [drawing, setDrawing] = useState<{ page: string; done(png: string): void; fail(): void } | null>(null);
  const tell = (work: Promise<unknown>, done: string) => void work.then(() => toast.show(done), () => toast.error(t("Couldn't copy.")));
  const copy = async () => { const text = tabbed(table); if (!copyPage(tableHtml(table, true), text)) await copyText(text); };
  const draw = () => new Promise<string>((done, fail) => {
    const late = () => fail(Error("late"));
    setDrawing({ page: tablePictureHtml.replace("<!--table-->", () => tableHtml(table)), done, fail: late });
    setTimeout(late, LATE_MS);
  }).finally(() => setDrawing(null));
  const heard = (message: unknown) => { const { png } = message as { png?: string }; if (png) drawing?.done(png); else drawing?.fail(); };
  return <View>
    <Markdown>{table.text}</Markdown>
    <View {...NOT_SAID} style={{ ...line, justifyContent: "flex-end", ...webStyle({ userSelect: "none" }) }}>
      <TextButton theme={theme} compact={compact} icon="Table" label={t("Copy table")} onPress={() => tell(copy(), t("Table copied"))} />
      {canCopyPicture() && <TextButton theme={theme} compact={compact} icon="Image" label={t("Copy as image")} disabled={!!drawing} onPress={() => tell(copyPicture(draw()), t("Image copied"))} />}
    </View>
    {drawing && <View pointerEvents="none" style={UNSEEN}><Page html={drawing.page} fill scrollEnabled={false} onMessage={heard} onError={drawing.fail} /></View>}
  </View>;
}

/** A message as Paseo draws it, with what can be done with its tables under each of them. */
export function Body({ text, theme, compact }: { text: string; theme: PluginTheme; compact: boolean }) {
  const parts = useMemo(() => partsOf(text), [text]);
  if (parts.length === 1 && typeof parts[0] === "string") return <Markdown>{text}</Markdown>;
  // As far apart as the blocks of a message are in Paseo.
  return <View style={{ gap: compact ? 12 : 16 }}>
    {parts.map((part, at) => typeof part === "string" ? <Markdown key={at}>{part}</Markdown> : <TableView key={at} table={part} theme={theme} compact={compact} />)}
  </View>;
}
