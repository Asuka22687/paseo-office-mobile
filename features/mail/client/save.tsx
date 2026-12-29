import { folderKeys } from "../../../kit/files/keys";
import type { PluginTheme } from "../../../host/contract";
import { useRpc } from "../../../host/client";
import { Icon, useToast } from "../../../host/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ComponentProps, useState } from "react";
import { mailAttachmentRpc } from "../shared";
import { useAndroidBack } from "../../../kit/back";
import { friendlyError, isTransportError } from "../../../kit/rpc-retry";
import { fileIcon } from "../../../kit/files/icons";
import { Picker } from "../../../kit/files/picker";
import { ListRow, ROW, Tile } from "../../../kit/design/look";
import { t } from "../../../core/shared/words";

/** A file that came or goes with a mail. The end of a long name tells its version, so that is always seen. */
export function FileRow({ name, style, ...row }: Omit<ComponentProps<typeof ListRow>, "title"> & { name: string }) {
  const picture = <Icon icon={fileIcon(name)} size={row.compact ? 22 : 16} />;
  return <ListRow {...row} title={name} middle icon={row.compact ? <Tile colors={row.theme.colors}>{picture}</Tile> : picture}
    style={{ minHeight: row.compact ? ROW : 31, paddingVertical: row.compact ? 4 : 0, paddingRight: 4, ...style }} />;
}

/** Asks where a message's attachments go and saves them there. Render `picker` anywhere on the screen. */
export function useSaveAttachments({ theme, hostId, compact, id, hidden }: {
  theme: PluginTheme; hostId: string; compact: boolean; id: string; hidden?: boolean;
}) {
  const save = useRpc(mailAttachmentRpc), toast = useToast(), client = useQueryClient();
  const [asked, setAsked] = useState<number[] | null>(null);
  useAndroidBack(!!asked && !hidden, () => setAsked(null));
  const work = useMutation({
    mutationFn: async ({ indexes, to }: { indexes: number[]; to: string }) => {
      if (indexes.length > 1) toast.show(t("Saving {0} {0|attachment|attachments}", indexes.length));
      let done = 0, problem = "";
      for (const index of indexes) {
        try { await save({ id, index, to }); done++; } catch (error) {
          problem ||= friendlyError(error);
          // One that Outlook will not give out, as an object in an old text, keeps no other from being saved. A PC that does not answer does.
          if (isTransportError(error) || / timed out/.test(String(error))) break;
        }
      }
      if (problem) throw Error((done ? t("Saved {0}, couldn't save {1}. ", done, indexes.length - done) : "") + problem);
      return t("Saved {1} {1|attachment|attachments} to '{0}'", to.replace(/\/$/, "").split("/").pop(), done);
    },
    retry: false, onSuccess: message => toast.show(message, { variant: "success" }), onError: error => toast.error(friendlyError(error)),
    onSettled: () => client.invalidateQueries({ queryKey: folderKeys.listings(hostId) }),
  });
  return {
    ask: (...indexes: number[]) => { if (!work.isPending) setAsked(indexes); }, busy: work.isPending,
    picker: asked && !hidden ? <Picker theme={theme} host={hostId} compact={compact} title={asked.length > 1 ? t("Save {0} {0|attachment|attachments} to?", asked.length) : t("Save to?")}
      label={t("Save here")} close={() => setAsked(null)} onFolder={to => work.mutate({ indexes: asked, to })} /> : null,
  };
}
