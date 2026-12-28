import { useAndroidBack } from "../../../kit/back";
import type { PluginTheme } from "../../../host/contract";
import { useRpc } from "../../../host/client";
import { HtmlFrame, type HtmlFrameHandle, Icon } from "../../../host/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Floating, Float } from "../../../kit/design/float";
import { memo, type ReactNode, useEffect, useRef, useState } from "react";
import { Linking, ScrollView, Text, View } from "react-native";
import { type MailAttachment, type MailListItem, type ReplyMode, mailGetRpc, mailPictureRpc, personLabel, personName } from "../shared";
import { under } from "../../../kit/design/menu-state";
import { nativeColors } from "../../../kit/design/native";
import { ActionBar, Badge, blockColors, blockOf, BlockRow, Group, HEAD, line, ListRow, Pills, reading, RowBody, type, veil } from "../../../kit/design/look";
import { ContextMenu } from "../../../kit/design/menu";
import { canGoOn, learn } from "./handoff";
import { changeInLists, ErrorView, fileSize, IconButton, Initial, LoadingView, longDate, MailError, mailKeys, refreshMail, shortDate } from "./ui";
import { isDark } from "../../../kit/design/tokens";
import { withRetry } from "../../../kit/rpc-retry";
import { FileRow, useSaveAttachments } from "./save";
import { t } from "../../../core/shared/words";

export const replyActions = [
  ["reply", "Reply", t("Reply")],
  ["replyAll", "ReplyAll", t("Reply all")],
  ["forward", "Forward", t("Forward##2")],
] as const;

/** An attachment that is opened. Of a mail with protected rights it is `secret`: out of the mail nothing protects it. */
export type OpenedFile = MailAttachment & { secret: boolean };

interface MailReaderProps {
  theme: PluginTheme;
  compact: boolean;
  leave?(): void;
  hostId: string;
  id: string;
  /** Its row in the list, where it has one. */
  item?: MailListItem;
  hidden: boolean;
  /** The messages above and below this one in the list, where there are any. */
  newer?: string;
  older?: string;
  /** Another message, or the list. */
  show(id: string | null): void;
  act(action: ReplyMode | "goOn" | "unread" | "delete" | "move"): void;
  onOpenAttachment(file: OpenedFile): void;
  /** What was done last, over the answers. */
  note?: ReactNode;
}

/** In a dark theme a message is dark too, and what is a picture in it stays as it is. Until the app is closed the user may want them as they were sent. */
const DARK = "<style>html{background:#fff;filter:invert(.9) hue-rotate(180deg)}img,video,[style*='url('],[background]{filter:invert(1) hue-rotate(180deg)}</style>";
/** Outlook writes the size of every letter into it, so all of it is enlarged. Android does that by itself for the size set there. */
const enlarged = (size: number) => size === 1 ? "" : `<style>#mail{zoom:${size}}</style>`;
let sent = false;

/** All it is given stays the same while the user works in the list beside it. */
export const MailReader = memo(function MailReader({ theme, compact, hostId, id, item, hidden, newer, older, show, act, leave, onOpenAttachment, note }: MailReaderProps) {
  const colors = theme.colors, paint = blockColors(colors), { edge, apart, outer } = blockOf(compact), side = edge + (compact ? 14 : 10);
  const queryClient = useQueryClient();
  const getMessage = useRpc(mailGetRpc);
  const [showAll, setShowAll] = useState(false), [allFiles, setAllFiles] = useState(false), [menu, setMenu] = useState<ReturnType<typeof under> | null>(null), [plain, setPlain] = useState(sent), night = isDark(colors.surface0);
  const [picture, setPicture] = useState<number | null>(null);
  useAndroidBack(!hidden, () => {
    if (menu) return setMenu(null);
    if (picture !== null) return setPicture(null);
    if (showAll) return setShowAll(false);
    show(null);
  });

  const message = useQuery({
    queryKey: mailKeys.message(hostId, id),
    enabled: !hidden,
    queryFn: async () => {
      let asked = 0;
      const data = await withRetry(() => { asked++; return getMessage({ id, markRead: true }); }, { attempts: 3, timeoutMs: 45_000 });
      learn(hostId, data);
      changeInLists(queryClient, hostId, new Set([id]), { unread: data.unread });
      // An answer that was lost on the way may have marked it.
      if (!data.unread && (data.wasUnread || asked > 1)) void refreshMail(queryClient, hostId, "unread", data.folderId);
      return data;
    },
    staleTime: Infinity,
    gcTime: 15_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });

  const save = useSaveAttachments({ theme, hostId, compact, id, hidden });

  const button = { theme, compact }, size = type(theme, compact);
  // Outlook takes its time. Until then what the list knows stands where it will be, and who knows it by that need not wait to throw it away.
  const here = message.data, data = here ?? (message.isError || !item ? undefined : { ...item, from: { name: item.from, address: "" }, cc: "", draft: undefined, protected: false, sensitivity: 0, attachments: [], page: "" });
  const files = data?.attachments ?? [], saveAll = () => save.ask(...files.map(file => file.index));
  // Whoever has not sent it yet does not answer it.
  const answers = data?.draft === undefined ? replyActions : canGoOn(hostId, id, data.draft) ? [["goOn", "SquarePen", t("Continue draft")] as const] : [];
  const steps = [
    { icon: "ChevronUp", label: t("Newer email"), disabled: !newer, onPress: () => show(newer!) },
    { icon: "ChevronDown", label: t("Older email"), disabled: !older, onPress: () => show(older!) },
  ], others = [
    { icon: "Mail", label: t("Mark as unread"), disabled: !here, onPress: () => act("unread") },
    { icon: "FolderInput", label: t("Move to folder##2"), disabled: !data, onPress: () => act("move") },
  ], paper = night ? [{ icon: plain ? "Moon" : "Sun", label: plain ? t("View dark") : t("View original colors"), onPress: () => setPlain(sent = !plain) }] : [], remove = { icon: "Trash2", label: t("Delete"), tone: "danger", disabled: !data, onPress: () => act("delete") } as const;
  const toolbar = (
    compact ? <View style={{ ...line, justifyContent: "space-between", minHeight: HEAD, paddingHorizontal: edge }}>
      <Pills theme={theme}><IconButton {...button} icon="ArrowLeft" label={t("List")} onPress={() => show(null)} /></Pills>
      <Pills theme={theme}>
        {steps.map(item => <IconButton key={item.label} {...button} {...item} />)}
        <IconButton {...button} icon="EllipsisVertical" label={t("Email menu")} onPress={event => setMenu(under(event))} />
        {leave && <IconButton {...button} icon="X" label={t("Close##2")} onPress={leave} />}
      </Pills>
    </View> : <View style={{ ...line, gap: 2, minHeight: 42, paddingHorizontal: edge }}>
      {
        answers.map(([mode, icon, label]) => <IconButton key={mode} {...button} icon={icon} label={label} showLabel disabled={!here} onPress={() => act(mode)} />)}
      <View style={{ flex: 1 }} />
      {[...steps, ...paper, ...others, remove].map(item => <IconButton key={item.label} {...button} {...item} />)}
      {leave && <IconButton {...button} icon="X" label={t("Close##2")} onPress={leave} />}
    </View>
  );
  const items = (list: { icon: string; label: string; disabled?: boolean; onPress(): void }[]) => list.map(({ label, onPress, ...item }) => ({ ...item, id: label, label, onSelect: onPress }));
  const dialog = menu && !hidden && <ContextMenu compact={compact} colors={nativeColors(theme)} onClose={() => setMenu(null)} menu={{ title: t("Email menu"), ...menu, groups: [
    items(others), items(files.length > 1 ? [{ icon: "Download", label: t("Save all {0} {0|attachment|attachments}", files.length), disabled: save.busy, onPress: saveAll }] : []), items(paper),
  ] }} />;

  if (!data) {
    return (
      <View style={{ flex: 1, backgroundColor: paint.ground }}>
        {toolbar}
        {message.isError ? <MailError theme={theme} hostId={hostId} error={message.error} onRetry={() => void message.refetch()} /> :
          <LoadingView theme={theme} label={t("Opening email...")} />}
        {dialog}
      </View>
    );
  }

  const names = (list: string) => list.split(";").map(name => name.trim()).filter(Boolean), recipients = names(`${data.to};${data.cc}`);
  const sensitivity = data.sensitivity == null ? t("Unavailable") : [t("General"), t("Personal"), t("Private"), t("Confidential")][data.sensitivity];
  const badges = [
    // An ordinary one is told with the other details.
    !!data.sensitivity && <Badge key="sensitivity" theme={theme} label={sensitivity} tone="warning" />,
    data.protected && <Badge key="protected" theme={theme} icon="Lock" label={t("Protected email")} tone="warning" />,
    data.importance === 2 && <Badge key="importance" theme={theme} icon="CircleAlert" label={t("Important")} tone="warning" />,
  ].filter(Boolean);
  const small = { color: colors.foregroundMuted, fontSize: size.small } as const;
  const shown = compact ? 2 : 3, rest = recipients.length > shown ? t(" and {0} more##2", recipients.length - shown) : "";
  // Three files and more would leave no room for the text of the message.
  const folded = compact && files.length > 2 && !allFiles;
  const rows = (folded ? files.slice(0, 1) : files).map(file => <FileRow key={file.index} {...button} name={file.name} detail={compact ? fileSize(file.size) : undefined} accessibilityLabel={t("Open {0}", file.name)}
    onPress={() => onOpenAttachment({ ...file, secret: data.protected })} onLongPress={() => save.ask(file.index)} {...!compact && { card: true, first: true, last: true, style: { flexGrow: 1, flexBasis: 240, maxWidth: 360 } }}
    end={<>{!compact && <Text style={small}>{fileSize(file.size)}</Text>}<IconButton {...button} icon="Download" label={t("Save {0}", file.name)} onPress={() => save.ask(file.index)} /></>} />);
  const all = files.length > 1 && <ListRow {...button} icon={<Icon name="Download" size={compact ? 20 : 15} color={colors.foreground} />} title={t("Save all")} accessibilityLabel={t("Save all {0} {0|attachment|attachments}", files.length)} disabled={save.busy} onPress={saveAll}
    {...compact ? { style: { flex: 1 } } : { card: true, first: true, last: true, style: { width: 150 } }} />;

  return (
    <View style={{ flex: 1, backgroundColor: paint.ground }}>
      {/* All of it is one page: who it is from and its files go up with what it says. */}
      <Floating theme={theme} compact={compact} list={"mail|" + data.id} head={toolbar} lines={note}><Float>{float => <ScrollView key={`header-${data.id}`} {...float.list} style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, gap: apart, paddingTop: float.top, paddingBottom: float.bottom + apart }}>
        <View style={{ gap: 8, paddingHorizontal: side }}>
          <Text selectable style={{ color: colors.foreground, fontSize: size.large, fontWeight: "700" }}>{data.subject || t("(No subject)")}</Text>
          {badges.length > 0 && <View style={{ ...line, flexWrap: "wrap", gap: 6 }}>{badges}</View>}
        </View>
        <Group compact={compact}>
          <BlockRow colors={colors} compact={compact} aria-expanded={showAll} onPress={() => setShowAll(value => !value)}>
            <RowBody {...button} strong icon={<Initial theme={theme} name={data.from.name || data.from.address} size={compact ? 40 : 30} />} title={compact ? personName(data.from) : personLabel(data.from)}
              detail={<View style={{ ...line, gap: 4 }}>
                <Text numberOfLines={1} style={{ ...small, flexShrink: 1 }}>{recipients.length ? t("To {0}{1}", recipients.slice(0, shown).join(", "), rest) : t("No recipients")}</Text>
                <Icon name={showAll ? "ChevronUp" : "ChevronDown"} size={14} color={colors.foregroundMuted} />
              </View>} end={<Text style={small}>{compact ? shortDate(data.received, "full") : longDate(data.received)}</Text>} />
          </BlockRow>
          {showAll && <View style={{ gap: 6, padding: compact ? 14 : 10 }}>
            {[[t("From"), personLabel(data.from)], [t("To"), names(data.to).join(", ")], [t("Cc"), names(data.cc).join(", ")], [t("Received"), longDate(data.received)], [t("Sensitivity"), sensitivity]].map(([label, value]) =>
              !!value && <View key={label} style={{ flexDirection: "row", gap: 8 }}>
                <Text style={{ ...small, width: size.small * 5 }}>{label}</Text>
                <Text selectable style={{ ...small, flex: 1, color: colors.foreground }}>{value}</Text>
              </View>)}
          </View>}
        </Group>
        {files.length > 0 && (!compact ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4, marginHorizontal: edge }}>{rows}{all}</View> : <Group>
          {rows}
          {files.length > 2 && <View style={{ flexDirection: "row", gap: blockOf(true).gap }}>
            <ListRow {...button} icon={<Icon name={folded ? "ChevronDown" : "ChevronUp"} size={20} color={colors.foregroundMuted} />} title={folded ? t("{0} more", files.length - 1) : t("Collapse")} onPress={() => setAllFiles(folded)} style={{ flex: 1 }} />
            {all}
          </View>}
        </Group>)}
      <View style={{ height: 1, marginHorizontal: side, backgroundColor: veil(colors.foreground, 0.1) }} />
      <View style={{ flexGrow: 1, marginHorizontal: edge, borderRadius: outer, overflow: "hidden" }}>
        {here ? <MailBody key={data.id} dark={night && !plain} theme={theme} hostId={hostId} id={id} picture={picture} setPicture={setPicture} page={data.page} onSave={save.ask} /> : <LoadingView theme={theme} label={t("Opening email...")} />}
      </View>
      </ScrollView>}</Float></Floating>
      {/* On a phone the answers are where the thumb is. */}
      {compact && <ActionBar theme={theme} actions={[...answers.map(([mode, icon, label]) => ({ icon, label, disabled: !here, onPress: () => act(mode) })), remove]} />}
      {save.picker}
      {dialog}
    </View>
  );
});

/** Beyond this a letter is scrolled within itself. */
const LONGEST = 30_000;
/** The most of a picture that goes to the page at once. Paseo takes no more than 4 MB. */
const PART = 3_000_000;

function MailBody({ theme, hostId, id, page, dark, picture, setPicture, onSave }: {
  theme: PluginTheme; dark: boolean; hostId: string; id: string; page: string; picture: number | null;
  setPicture(value: number | null): void; onSave(index: number): void;
}) {
  const [error, setError] = useState<string | null>(null);
  const frame = useRef<HtmlFrameHandle>(null), client = useQueryClient(), readPicture = useRpc(mailPictureRpc);
  /** Counts the times the page asked: Android may draw it anew. Nothing more is brought for one that is gone. */
  const asked = useRef(0);
  useEffect(() => () => { asked.current++; }, []);
  const bring = async (index: number, time: number) => {
    // The text is there, so nobody is told and could try again. A phone that was put away a moment or went to another network takes a while.
    const { picture } = await client.fetchQuery({ queryKey: [...mailKeys.all(hostId), "picture", id, index], queryFn: () => withRetry(() => readPicture({ id, index }), { attempts: 8, longestMs: 5000 }), staleTime: Infinity, gcTime: 15_000, retry: false })
      .catch(() => ({ picture: "" }));
    for (let at = 0; asked.current === time && at <= picture.length; at += PART) frame.current?.postMessage({ type: "picture", index, data: picture.slice(at, at + PART), more: at + PART <= picture.length });
  };
  /** Two at a time: one travels while Outlook gives out the next, and another message that is opened meanwhile does not wait long. */
  const bringAll = (wanted: number[]) => {
    const time = ++asked.current, next = async () => { while (wanted.length && asked.current === time) await bring(wanted.shift()!, time); };
    void next();
    void next();
  };
  if (!HtmlFrame) {
    return <ErrorView theme={theme} message={t("This Paseo app version can't display email bodies. Update the app.")} />;
  }
  if (error) return <ErrorView theme={theme} message={error} />;
  return (
    <View style={{ flexGrow: 1, backgroundColor: dark ? "#1a1a1a" : "#ffffff" }}>
      {picture !== null && (
        <View style={{ flexDirection: "row", justifyContent: "space-between", backgroundColor: blockColors(theme.colors).rest }}>
          <IconButton theme={theme} compact icon="Download" showLabel label={t("Save original image")} onPress={() => { onSave(picture); setPicture(null); }} />
          <IconButton theme={theme} compact icon="X" label={t("Cancel")} onPress={() => setPicture(null)} />
        </View>
      )}
      <HtmlFrame
        ref={frame}
        html={(dark ? DARK : "") + enlarged(reading(theme)) + page}
        autoHeight={{ min: 120, max: LONGEST }}
        onMessage={(message) => {
          const { type, index, href, wanted } = (message ?? {}) as { type?: string; index?: number; href?: string; wanted?: number[] };
          if (type === "pictures" && Array.isArray(wanted)) bringAll(wanted.filter(Number.isSafeInteger));
          if (type === "saveImage" && index && Number.isSafeInteger(index)) setPicture(index);
          if (type === "link" && typeof href === "string" && /^(https?:|mailto:)/i.test(href)) void Linking.openURL(href).catch(() => undefined);
        }}
        onError={(event) => {
          if (event.type === "load") setError(t("Couldn't display message body: {0}", event.message));
        }}
      />
    </View>
  );
}
