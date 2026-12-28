import { Fold, useHead } from "../../../kit/design/fold";
import { useAndroidBack } from "../../../kit/back";
import { canShare } from "../../../kit/inside/share";
import { TransferBar, useTransfers } from "../../../kit/transfers";
import { CadTimeline } from "../../../kit/viewer/timeline";
import { viewerKindOf } from "../../../core/shared/viewers";
import { ViewerProgress } from "../../../kit/design/progress";
import { EmbeddedViewer, useNote } from "../../../kit/viewer/for-file";
import { viewerFor } from "../../../kit/viewer/registry";
import { normalizePath } from "../../../kit/files/model";
import { imageGestures } from "../image-gestures";
import type { PluginTheme } from "../../../host/contract";
import { useRpc } from "../../../host/client";
import type { PageProps } from "../../../kit/pages";
import { HtmlFrame, useToast } from "../../../host/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { openLocalRpc } from "../../../core/shared/folders";
import { mailAttachmentRpc, mailImageRpc } from "../shared";
import { extensionOf } from "../../../core/shared/file-types";
import { blockColors } from "../../../kit/design/look";
import { Empty } from "../../../kit/design/ui";
import { giveFiles } from "./handoff";
import { DiscardChanges, ErrorView, IconButton, fileSize, mailKeys, Top } from "./ui";
import { friendlyError, withRetry } from "../../../kit/rpc-retry";
import { useSaveAttachments } from "./save";
import { t } from "../../../core/shared/words";

const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "bmp", "webp"];

/**
 * A mail attachment, opened with the same viewers as the Folders tab. Params: `id` and `index`
 * of the attachment and its `name`.
 */
export function MailFileScreen(props: PageProps & { /** Stays within the company's PCs. */ secret: boolean; onBack(): void }) {
  const { theme, layout: { compact }, host, params: { id = "", name = "", ...params }, secret, onBack: close } = props;
  const toast = useToast();
  const save = useRpc(mailAttachmentRpc);
  const openLocal = useRpc(openLocalRpc);
  const index = Number(params.index);
  const extension = extensionOf(name), picture = IMAGE_EXTENSIONS.includes(extension);
  const kind = viewerKindOf(extension);
  const timeline = useMemo(() => kind && new CadTimeline(host.id, kind, 0, t("Getting attachment from PC")),
    [host.id, kind, id, index]);

  const file = useQuery({
    queryKey: [...mailKeys.all(host.id), "attachment", id, index],
    queryFn: () => withRetry(() => save({ id, index }), { attempts: 8, timeoutMs: 60_000 }),
    enabled: Boolean(id) && Number.isFinite(index),
    staleTime: Infinity,
    retry: false,
  });
  const saving = useSaveAttachments({ theme, hostId: host.id, compact, id, hidden: props.hidden });
  const reveal = useMutation({
    mutationFn: (path: string) => openLocal({ editorId: "explorer", path }),
    onSuccess: () => toast.show(t("Opened in File Explorer on the PC")),
    onError: (error) => toast.error(friendlyError(error)),
  });

  const [modified, setModified] = useState(false), transfers = useTransfers(host.id);
  /** The PC gives out what was saved in the viewer. A copy without the last changes would look as if they were in it. */
  const asSaved = (go: () => void) => modified ? toast.error(t("Save your changes first")) : go(), store = () => asSaved(() => saving.ask(index));
  /** The way out that waits for an answer, as it loses the changes. */
  const [discard, setDiscard] = useState<{ go(): void } | null>(null);
  const end = (go: () => void) => modified ? setDiscard({ go }) : go();
  const backRef = useRef<() => boolean>(null);
  function back() {
    if (discard) return setDiscard(null);
    if (!backRef.current?.()) end(close);
  }
  useAndroidBack(!props.hidden, back);

  const button = { theme, compact }, { leave } = props, { bar, onDown } = useHead(`${id}-${index}`), note = useNote(theme);
  const header = (
    <Top {...button} before={<IconButton {...button} icon="ArrowLeft" label={t("Back to email")} onPress={back} />} middle title={name} {...note.head}>
      {file.data && !secret && <IconButton {...button} icon="Mail" label={t("Attach to email")} showLabel={!compact} onPress={() => asSaved(() => giveFiles(host.id, [normalizePath(file.data.path)]))} />}
      {file.data && !secret && canShare() && <IconButton {...button} icon="Share2" label={t("Share")} onPress={() => asSaved(() => void transfers.share(normalizePath(file.data.path)))} />}
      <IconButton {...button} icon="Download" label={t("Save to PC")} showLabel={!compact} onPress={store} disabled={saving.busy} />
      {file.data && !compact && <IconButton {...button} icon="FolderOpen" label={t("Show in PC Explorer")} onPress={() => reveal.mutate(file.data.path)} />}
      {leave && <IconButton {...button} icon="X" label={t("Close##2")} onPress={() => end(leave)} />}
    </Top>
  );

  const viewer = picture ? undefined : viewerFor(extension);
  let body: ReactNode;
  if (file.isError) {
    body = <ErrorView theme={theme} message={friendlyError(file.error)} onRetry={() => void file.refetch()} />;
  } else if (viewer && (timeline || file.data)) {
    body = <EmbeddedViewer onDown={compact ? onDown : undefined} onNote={compact ? note.onNote : undefined} backRef={backRef} setModified={setModified} timeline={timeline} viewer={viewer} screen={props} path={file.data?.path ?? ""} id={`mail-file-${id}-${index}`} />;
  } else if (!file.data) {
    body = <ViewerProgress key={name} centered theme={theme} label={t("Getting attachment")} seconds={4} />;
  } else if (picture) {
    body = <ImageView onSave={store} theme={theme} hostId={host.id} path={file.data.path} />;
  } else {
    body = <Empty theme={theme} icon="File" title={name} detail={t("{0} · Can't preview this format.\nSave to PC to open.", fileSize(file.data.size))} actions={[{ label: t("Save to PC"), onPress: store }]} />;
  }

  return (
    <View style={{ flex: 1, backgroundColor: blockColors(theme.colors).ground }}>
      {!compact && header}
      {discard && !props.hidden && <DiscardChanges theme={theme} compact={compact} title={t("Close attachment?")}
        onKeep={() => setDiscard(null)} onDiscard={discard.go} />}
      {compact ? <Fold {...bar} head={header}>{body}</Fold> : <View style={{ flex: 1 }}>{body}</View>}
      <TransferBar theme={theme} transfers={transfers} />
      {saving.picker}
      {note.view}
    </View>
  );
}

function ImageView({ theme, hostId, path, onSave }: { onSave(): void; theme: PluginTheme; hostId: string; path: string }) {
  const readImage = useRpc(mailImageRpc);
  const image = useQuery({
    queryKey: [...mailKeys.all(hostId), "image", path],
    queryFn: () => withRetry(() => readImage({ path }), { attempts: 2, timeoutMs: 60_000 }),
    staleTime: Infinity,
    // A single attachment can expand to 27 MB of base64. Release it on close.
    gcTime: 0,
    retry: false,
  });
  const { ground } = blockColors(theme.colors), html = useMemo(() => !image.data ? "" :
    `<style>html,body{margin:0;height:100%;background:${ground}}` +
    "body{display:flex;align-items:center;justify-content:center}img{max-width:100%;max-height:100%;object-fit:contain}</style>" +
    `<img src="data:${image.data.mime};base64,${image.data.data}#paseo-1"><script>${imageGestures}</script>`,
    [image.data, ground]);
  if (image.isError) return <ErrorView theme={theme} message={friendlyError(image.error)} onRetry={() => void image.refetch()} />;
  if (!image.data) return <ViewerProgress key={path} centered theme={theme} label={t("Preparing image preview")} seconds={3} />;
  if (!HtmlFrame) return <ErrorView theme={theme} message={t("This Paseo app version can't display images. Update the app.")} />;
  return <HtmlFrame html={html} fill scrollEnabled onMessage={message => {
    if ((message as { type?: string } | null)?.type === "saveImage") onSave();
  }} />;
}
