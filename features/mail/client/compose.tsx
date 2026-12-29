import { useAndroidBack } from "../../../kit/back";
import type { PluginTheme, RpcOutput } from "../../../host/contract";
import { useRpc } from "../../../host/client";
import { Picker } from "../../../kit/files/picker";
import { Icon, ScrollView, TextInput, useToast } from "../../../host/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { type ScrollView as NativeScrollView, Text, View } from "react-native";
import { Pressable } from "../../../kit/design/press";
import { type ReplyMode, mailGetRpc, mailPoliciesRpc, mailPrepareRpc, mailSendRpc, UNSURE } from "../shared";
import { drafts, giveFiles, leftAnswer, mailId, mailOf, savedAs, sending, settle, told, useSameMail } from "./handoff";
import { People, rememberNames } from "./people";
import { useKeyboard } from "../../../kit/keyboard";
import { blockColors, blockOf, BlockRow, Group, line, ListRow, type } from "../../../kit/design/look";
import { FileRow } from "./save";
import { DiscardChanges, formRow, IconButton, LoadingView, MailError, refreshMail, recipientText, Top } from "./ui";
import { Answers } from "../../../kit/design/dialog";
import { useMenu } from "../../../kit/design/menu";
import { Sheet } from "../../../kit/design/sheet";
import { friendlyError, isTransportError, withRetry } from "../../../kit/rpc-retry";
import { webStyle } from "../../../kit/web";
import { says, t } from "../../../core/shared/words";

/** A new message, or a reply or forward of `source`. */
export interface ComposeTarget {
  source?: { id: string; mode: ReplyMode };
  /** Files to attach, chosen in the folder tab. */
  files?: string[];
  /** The draft of Outlook it goes on from. */
  draft?: { id: string; changed: string };
  /** Changes for each new compose, so the form starts empty again. */
  key: number | string;
}

const MODE_TITLE: Record<ReplyMode, string> = { reply: t("Reply"), replyAll: t("Reply all"), forward: t("Forward##2") };

const EMPTY = { to: "", cc: "", bcc: "", subject: "", text: "" };
type Field = keyof typeof EMPTY;
type Policy = { id: string; name: string };
export interface Draft {
  host: string; target: ComposeTarget; given: typeof EMPTY; mail: typeof EMPTY; files: string[]; policy: Policy | null;
  prepared?: RpcOutput<typeof mailPrepareRpc>;
  /** What is asked before it is closed, once Outlook would not have it among its drafts or did not say whether it has. */
  refused: string;
}

export function MailCompose({ theme, compact, hostId, target, hidden, onClose, onSaved, onGoOn }: {
  theme: PluginTheme; compact: boolean; hostId: string; target: ComposeTarget; hidden?: boolean; onClose(): void; /** It is among the drafts of Outlook, by this name. */ onSaved(id?: string): void;
  /** The same answer was closed before: that draft goes on instead. */ onGoOn(id: string): void;
}) {
  const colors = theme.colors;
  const toast = useToast();
  const queryClient = useQueryClient();
  const prepare = useRpc(mailPrepareRpc);
  const getMessage = useRpc(mailGetRpc);
  const send = useRpc(mailSendRpc);
  const id = mailId(hostId, target), current = () => drafts.get(id) ?? sending.get(id);
  // Input stays local until React commits it. All screens then share that very draft, including its files and policy.
  const [form, show] = useState<Draft>(() => current() ?? {
    host: hostId, target: { ...target, files: undefined }, given: EMPTY, mail: EMPTY, files: [], policy: null, refused: "",
  });
  const { mail, files, policy } = form, [resumed] = useState(form.prepared);
  // A close can come with the last letter, before the next render.
  const latest = useRef(form), submitting = useRef(false);
  const display = (next: Draft) => show(latest.current = next);
  const edit = (patch: Partial<Omit<Draft, "host" | "target">>) => display({ ...latest.current, ...patch });
  const attach = (paths: string[]) => edit({ files: [...new Set([...latest.current.files, ...paths])] });
  // Those in copy have no line of their own while there are none. A phone folds both away, a computer the hidden ones. A line that
  // was there stays when the last one in it is taken out, for whom comes instead.
  const [more, setMore] = useState(false), { current: stood } = useRef({ cc: false, bcc: false });
  const showBcc = stood.bcc ||= more || !!mail.bcc, showCc = stood.cc ||= !compact || showBcc || !!mail.cc;
  const [picker, setPicker] = useState(false);
  const [dialog, setDialog] = useState<"choose" | "required" | "discard" | null>(null);
  const readPolicies = useRpc(mailPoliciesRpc);
  const policies = useQuery({
    queryKey: ["mail-policies", hostId],
    queryFn: () => withRetry(() => readPolicies({}), { timeoutMs: 15_000 }),
    staleTime: 300_000,
    retry: false,
  });
  const choices = [
    ...(target.source ? [{ id: "inherit", name: t("Keep original label"), description: t("For replying to protected mail") }] : []),
    { id: "normal", name: t("General"), description: "" },
    ...(policies.data ?? []),
  ];
  const unlike = (other?: Draft) => {
    const { files, policy, mail, given } = latest.current;
    return files.join("\n") !== (other?.files.join("\n") ?? "") || policy?.id !== other?.policy?.id || (Object.keys(EMPTY) as Field[]).some(key => mail[key] !== (other?.mail ?? given)[key]);
  };
  const forget = () => { drafts.delete(id); };
  const follow = () => {
    if (hidden || submitting.current) return;
    const now = current();
    if (now) display(now);
    // Removing the last edit on the other screen removes the draft as well.
    else if (unlike()) edit({ mail: latest.current.given, files: [], policy: null, refused: "" });
  }, same = useSameMail(id, { close: onClose, follow });
  useEffect(follow, [hidden]);
  // Files sent over from the folder tab join what is being written.
  useEffect(() => { if (target.files) attach(target.files); }, [target.files]);
  const source = target.source;

  // A reply starts with the recipients and subject Outlook itself would use.
  const prepared = useQuery({
    queryKey: ["mail", hostId, "prepare", source?.id ?? "", source?.mode ?? ""],
    queryFn: async () => await leftAnswer(hostId, source!, id => withRetry(() => getMessage({ id }), { timeoutMs: 25_000 })) || withRetry(() => prepare(source!), { timeoutMs: 25_000 }),
    enabled: !!source && !resumed,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const left = typeof prepared.data === "string" ? prepared.data : "", preparedData = resumed ?? (left ? undefined : prepared.data as Draft["prepared"]);
  useEffect(() => { if (left) onGoOn(left); }, [left]);
  useEffect(() => {
    if (!preparedData || preparedData === resumed) return;
    const start = { ...EMPTY, to: recipientText(preparedData.to), cc: recipientText(preparedData.cc), subject: preparedData.subject };
    rememberNames([...preparedData.to, ...preparedData.cc]);
    edit({ given: start, mail: start, prepared: preparedData });
  }, [preparedData]);

  const keep = () => {
    const saved = savedAs(id);
    same.wrote(unlike() || saved && (unlike(saved) || told.has(id)) ? latest.current : undefined);
  };
  useEffect(() => {
    // A draft received from another form or already on its way is not a new edit.
    if (!submitting.current && latest.current === form && form !== current()) keep();
  }, [form]);

  const submit = useMutation({
    retry: false,
    mutationFn: (draft: boolean) => {
      // Whoever comes back while it is on its way must not send it again.
      forget();
      return send({ ...mailOf(id, sending.get(id) ?? latest.current), draft });
    },
    onSuccess: (result) => {
      settle(id, result.id && result.changed ? { id: result.id, changed: result.changed } : undefined);
      if (result.sent) toast.show(t("Email sent"), { variant: "success" });
      else onSaved(result.id);
      void refreshMail(queryClient, hostId, "all");
      same.done();
    },
    onError: (error, draft) => {
      const unsure = error instanceof Error && says(error.message, UNSURE);
      const lost = unsure || isTransportError(error) || (error instanceof Error && /Plugin RPC timed out: .*\.mail\.send\b/i.test(error.message));
      submitting.current = false;
      // The PC knows what became of a mail whose answer was lost on the way to the phone, and does not save it twice.
      const refused = !draft || (lost && !unsure) ? "" : t("This email {0} Drafts. Close it?", unsure ? t("may not be saved to") : t("wasn't saved to"));
      same.failed();
      // Another screen may have gone on writing it meanwhile.
      if (!drafts.has(id)) { edit({ refused }); keep(); }
      giveFiles(hostId, []);
      if (lost) {
        toast.error(draft
          ? t("Didn't receive save result. Check Drafts before saving again.")
          : t("Couldn't confirm sending. Check Sent Items and Outbox before sending again."));
      } else toast.error(friendlyError(error));
    },
  });

  // A second press can arrive before the pending state disables the toolbar.
  const submitOnce = (draft: boolean) => {
    if (submitting.current) return;
    if (!same.begin(latest.current)) return void toast.error(t("This email is already sending."));
    submitting.current = true;
    submit.mutate(draft);
  };
  const busy = submit.isPending;
  /** What was written is never lost by leaving: Outlook gets it among its drafts, and nobody has to wait for that. */
  function close() {
    if (busy || submitting.current) return;
    // Outlook may have it as it was when the app was out of sight, and not as it was before and is again.
    const saved = savedAs(id), unsaved = unlike(saved) || !!saved && told.has(id);
    // It would come back each time, and nobody could get out of it.
    if (unsaved && latest.current.refused) return setDialog("discard");
    // While another screen still sends it as it was, what was written here since stays unfinished.
    if (unsaved) submitOnce(true);
    else if (saved) { forget(); onSaved(target.draft!.id); }
    if (submitting.current) forget();
    onClose();
  }
  useAndroidBack(!hidden, () => {
    if (dialog) return setDialog(null);
    if (picker) return setPicker(false);
    close();
  });
  // The keyboard comes up over the line that was touched.
  const scroll = useRef<NativeScrollView>(null), place = useRef({ offset: 0, touched: 0, from: 0 });
  const { box, measure, top, covered, open } = useKeyboard(!hidden);
  useEffect(() => {
    const { touched, from } = place.current, under = touched + 48 - (top.current ?? Infinity);
    if (!open || under <= 0) return;
    const timer = setTimeout(() => scroll.current?.scrollTo({ y: from + under }), 80);
    return () => clearTimeout(timer);
  }, [open]);
  const menus = useMenu(theme, compact), button = { theme, compact }, size = type(theme, compact), { edge, apart } = blockOf(compact), paint = blockColors(colors);
  const [titled, setTitled] = useState(false), [tall, setTall] = useState(0);

  /** An answer waits for whom it goes to. */
  const ready = !source || !!preparedData;
  const typing = (key: Field) => ({ value: mail[key], onChangeText: (value: string) => edit({ mail: { ...latest.current.mail, [key]: value } }),
    placeholderTextColor: colors.foregroundMuted, editable: !busy });

  const who = (label: string, key: "to" | "cc" | "bcc", placeholder?: string, trailing?: ReactNode) =>
    <People {...button} host={hostId} label={label} value={mail[key]} onChange={typing(key).onChangeText} disabled={busy} placeholder={placeholder}
      tall={tall} toTop={y => scroll.current?.scrollTo({ y })}>{trailing}</People>;

  return (
    <View ref={box} onLayout={measure} style={{ flex: 1, paddingBottom: covered, backgroundColor: paint.ground }}>
      <Top {...button} before={<IconButton {...button} icon="X" label={t("Close")} onPress={close} disabled={busy} />} title={source ? MODE_TITLE[source.mode] : t("New mail")}>
        <IconButton {...button} icon="Paperclip" label={t("Attach file")} showLabel={!compact} onPress={() => setPicker(true)} disabled={busy || !ready} />
        {/* It has a ground, so it stands as far from the edge as what is below it. */}
        <View style={{ marginRight: compact ? edge - 4 : 0 }}><IconButton {...button} icon="Send" label={busy ? t("Sending") : t("Send")} showLabel tone="accent" onPress={() => {
          const { to, cc, bcc } = mailOf(id, latest.current);
          if (![to, cc, bcc].some(list => list.length)) toast.error(t("Enter a recipient."));
          else if (policy) submitOnce(false);
          else setDialog("required");
        }} disabled={busy || !ready} /></View>
      </Top>
      {picker && !hidden && <Picker theme={theme} host={hostId} compact={compact} title={t("Attach file")} label={t("Attach")} taken={files} close={() => setPicker(false)}
        onFiles={attach} />}
      {dialog === "discard" && !hidden && <DiscardChanges theme={theme} compact={compact} title={form.refused}
        onKeep={() => { edit({ refused: "" }); setDialog(null); }} onDiscard={() => { forget(); same.done(); }} />}
      {dialog && dialog !== "discard" && !hidden && (
        <Sheet theme={theme} compact={compact} title={t("Choose sensitivity label")} close={() => setDialog(null)}>
          {policies.isPending && <Text style={{ paddingHorizontal: edge + 14, color: colors.foregroundMuted, fontSize: size.text }}>{t("Checking company policy…")}</Text>}
          {(policies.isError || policies.data?.length === 0) &&
            <IconButton {...button} showLabel tone="danger" icon="RefreshCw" label={t("Couldn't load company policy · Retry")} onPress={() => void policies.refetch()} />}
          <Group compact={compact}>{choices.map(option => (
            <ListRow {...button} key={option.id} accessibilityRole="radio" aria-checked={option.id === policy?.id} current={option.id === policy?.id}
              title={option.name} detail={option.description} onPress={() => { edit({ policy: option }); if (dialog === "choose") setDialog(null); }} />
          ))}</Group>
          {dialog === "required" && <View style={{ paddingHorizontal: edge + 2 }}><Answers {...button} answers={[
            { label: policy ? t("Send as {0}", policy.name) : t("Choose a label to send"), tone: "accent", disabled: !policy, onPress: () => { setDialog(null); submitOnce(false); } }]} /></View>}
        </Sheet>
      )}
      {/* Without them the answer cannot be sent, so nothing is to be written yet. */}
      {!ready ? prepared.isError ? <MailError theme={theme} hostId={hostId} error={prepared.error} onRetry={() => void prepared.refetch()} /> : <LoadingView theme={theme} /> : <ScrollView ref={scroll} style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, paddingBottom: apart }} keyboardShouldPersistTaps="handled" scrollEventThrottle={32}
        onLayout={event => setTall(Math.round(event.nativeEvent.layout.height))}
        onScroll={event => { place.current.offset = event.nativeEvent.contentOffset.y; }}
        onTouchStart={event => { place.current = { ...place.current, touched: event.nativeEvent.touches[0]?.pageY ?? 0, from: place.current.offset }; }}>
        {who(t("To"), "to", t("Name or email"), !showBcc && (compact ?
          <IconButton {...button} icon="ChevronDown" label={t("Cc and Bcc")} onPress={() => setMore(true)} /> :
          <Pressable accessibilityRole="button" onPress={() => setMore(true)} style={{ minHeight: 36, justifyContent: "center", paddingHorizontal: 10 }}>
            <Text style={{ color: colors.foregroundMuted, fontSize: size.small }}>{t("Bcc")}</Text>
          </Pressable>
        ))}
        {showCc && who(t("Cc"), "cc")}
        {showBcc && who(t("Bcc"), "bcc")}
        <View style={{ ...line, gap: 8, paddingHorizontal: 14, ...formRow(theme, compact, titled) }}>
          <Text style={{ color: colors.foregroundMuted, fontSize: size.text, width: size.text * 5 }}>{t("Subject")}</Text>
          <TextInput {...typing("subject")} accessibilityLabel={t("Subject")} autoCapitalize="none" autoCorrect={false} onFocus={() => setTitled(true)} onBlur={() => setTitled(false)}
            style={{ flex: 1, minWidth: 0, minHeight: compact ? 48 : 34, color: colors.foreground, fontSize: size.name, paddingVertical: 0, ...webStyle({ outlineWidth: 0, outlineStyle: "none" }) }} />
        </View>
        <View style={formRow(theme, compact, false)}><BlockRow colors={colors} compact={compact} disabled={busy} onPress={({ nativeEvent: { pageX, pageY } }) => policies.data?.length ? menus.open(t("Sensitivity label"), { pageX, pageY }, [choices.map(option => ({ id: option.id, label: option.name, icon: "Shield", on: option.id === policy?.id, onSelect: () => edit({ policy: option }) }))]) : setDialog("choose")} style={{ minHeight: compact ? 50 : 36, paddingHorizontal: 14 }}>
          <Text style={{ color: colors.foregroundMuted, fontSize: size.text }}>{t("Sensitivity label")}</Text>
          <Text numberOfLines={1} style={{ flex: 1, textAlign: "right", color: policy ? colors.foreground : colors.foregroundMuted, fontSize: size.text, fontWeight: policy ? "600" : "400" }}>{policy?.name ?? t("Choose when sending")}</Text>
          <Icon name="ChevronDown" size={15} color={colors.foregroundMuted} />
        </BlockRow></View>
        {files.length > 0 && <View style={{ marginBottom: apart }}><Group compact={compact}>{files.map(path => <FileRow key={path} {...button} name={path.split("/").pop()!} accessible={false} disabled
          detail={<Text numberOfLines={1} ellipsizeMode="middle" style={{ fontSize: size.small, color: colors.foregroundMuted }}>{path}</Text>}
          end={<IconButton {...button} icon="X" label={t("Remove attachment")} disabled={busy} onPress={() => edit({ files: latest.current.files.filter(file => file !== path) })} />} />)}</Group></View>}
        <View style={{ flexGrow: 1, marginHorizontal: edge }}>
          <TextInput {...typing("text")} accessibilityLabel={t("Contents")} placeholder={t("Write a message")} multiline textAlignVertical="top"
            style={{ flexGrow: 1, minHeight: compact ? 220 : 280, color: colors.foreground, fontSize: size.name, lineHeight: Math.round(size.name * 1.45), paddingHorizontal: 14, paddingVertical: 12, ...webStyle({ outlineWidth: 0, outlineStyle: "none" }) }}
          />
        </View>
        {source && <View style={{ ...line, gap: 8, paddingHorizontal: edge + 14, paddingTop: apart }}>
          <Icon name="Quote" size={14} color={colors.foregroundMuted} />
          <Text style={{ color: colors.foregroundMuted, fontSize: size.small, flex: 1 }}>{t("The original email will be included below{0}.", source.mode === "forward" && preparedData && preparedData.attachments > 0 ? t(" ({0} {0|attachment|attachments} included)", preparedData.attachments) : "")}</Text>
        </View>}
      </ScrollView>}
      {menus.view}
    </View>
  );
}
