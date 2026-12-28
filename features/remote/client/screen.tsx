import { useRpc, useSettings, useSubscription } from "../../../host/client";
import { copyText, HtmlFrame, type HtmlFrameHandle, TextInput, useToast } from "../../../host/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { Platform, View } from "react-native";
import { NAMED, type Quality, QUALITIES, remoteAdminRpc, remoteAliveRpc, remoteBlankRpc, remoteClipboardRpc, remoteEndRpc, remoteFileRpc, remoteOpenRpc, remotePowerRpc, remoteRelaySubscription, remoteRestRpc, remoteSendRpc, remoteShowRpc, remoteView, remoteWakeRpc } from "../shared";
import { useAndroidBack } from "../../../kit/back";
import type { PageProps } from "../../../kit/pages";
import { usePcs } from "../../../kit/pcs";
import { friendlyError, isTransportError } from "../../../kit/rpc-retry";
import { useKeyboard } from "../../../kit/keyboard";
import { blockColors, ink, line, veil } from "../../../kit/design/look";
import { fieldStyle, IconButton } from "../../../kit/design/ui";
import { remoteViewerHtml } from "../frames/remote-viewer.generated";
import { AskRemote, type Question } from "./ask";
import { toBase64 } from "./base64";
import { connectTo } from "./connect";
import { speaking } from "../../../kit/speaking";
import { t } from "../../../core/shared/words";

const ALIVE_MS = 15_000, KEYBOARD_MS = 900;
/** Kept while the app runs, for every PC. */
const chosen: { quality: Quality; way: string } = { quality: "high", way: "auto" };
/** The tap on another PC's page that this one has already followed. Coming back to the page later must not connect again. */
let followed = "";
const FOLLOW_MS = 20_000;

type Tell = (message: Record<string, unknown>) => void;
type Message = { type?: string; id?: string | number; sdp?: string; text?: string; on?: boolean; manual?: boolean; quality?: Quality; way?: string; got?: number; held?: number; seq?: number; items?: [number, string][]; session?: string; old?: string; why?: string; display?: string; name?: string; transfer?: string; piece?: string; first?: boolean; last?: boolean; done?: boolean; action?: "lock" | "restart"; rest?: boolean; question?: Question };

type Session = { id: string; quality: Quality; old?: string; why?: string };
/** A session over Paseo's own connection, for as long as this is shown. */
function Relay({ id, quality, old, why, tell }: Session & { tell: Tell }) {
  const state = useSubscription(remoteRelaySubscription, { id, quality, old, why }, event => tell({ type: "down", id, data: toBase64(event) }));
  const { status } = state, message = state.status === "error" ? friendlyError(state.error) : "";
  useEffect(() => { if (status === "error" || status === "closed") tell({ type: "relayClosed", id, message, offline: status === "closed" || (state.status === "error" && isTransportError(state.error)) }); }, [status, message]);
  return null;
}

/** The PC's screen. The page in the frame does everything but talk to the PC, which goes through Paseo. */
export function RemoteScreen({ hidden, theme, host, layout, leave, params: { connect, fromList } }: PageProps) {
  const wake = useRpc(remoteWakeRpc), open = useRpc(remoteOpenRpc), show = useRpc(remoteShowRpc), rest = useRpc(remoteRestRpc), alive = useRpc(remoteAliveRpc), send = useRpc(remoteSendRpc);
  const admin = useRpc(remoteAdminRpc), power = useRpc(remotePowerRpc), blank = useRpc(remoteBlankRpc);
  const endOf = useRpc(remoteEndRpc), clipboard = useRpc(remoteClipboardRpc), file = useRpc(remoteFileRpc);
  const seen = useSettings(remoteView), named = seen.status === "ready" && seen.values.connected < NAMED;
  const toast = useToast(), frame = useRef<HtmlFrameHandle>(null);
  const [wanted, setWanted] = useState(false), [ready, setReady] = useState(false), [relay, setRelay] = useState<Session>();
  const [question, setQuestion] = useState<Question>();
  /** The one that is watched, whichever way it goes. */
  const session = useRef<string>(undefined), { current: viewer } = useRef(String(Math.random()));
  const tell: Tell = message => { frame.current?.postMessage(message as never); };
  const { colors } = theme, paint = useMemo(() => { const { rest, over } = blockColors(colors); return { ...colors, ink: ink(colors), rest, over, soft: veil(colors.accent, 0.18) }; }, [colors]);
  // The right colours from the first moment. Later changes are told, as new HTML would end the session.
  const html = useMemo(() => speaking(remoteViewerHtml) + `<style>:root{${Object.entries(paint).map(([name, color]) => `--${name}:${color}`).join(";")}}</style>`, []);

  useEffect(() => {
    if (!wanted || hidden) return;
    const timer = setInterval(() => void alive({ session: session.current }).catch(() => {}), ALIVE_MS);
    return () => clearInterval(timer);
  }, [wanted, hidden]);
  // Also when this whole screen is closed. The PC would wait for a minute whether someone comes back.
  useEffect(() => { if (wanted) return () => void endOf({ session: session.current, left: true, viewer }).catch(() => {}); }, [wanted]);
  useEffect(() => { if (ready) tell({ type: "shown", on: !hidden }); }, [ready, hidden]);
  useEffect(() => { if (ready) tell({ type: "settings", colors: paint, name: host.label }); }, [ready, paint, host.label]);
  useEffect(() => { if (ready) tell({ type: "settings", leave: !!leave }); }, [ready, leave]);
  useAndroidBack(wanted && !hidden, () => tell({ type: "back" }));
  // However Paseo reaches them: the same Wi-Fi, Tailscale or its relay.
  const known = usePcs(host.id);
  const pcs = known.map(({ id, label, status, pc }) => {
    const own = id === host.id, online = status === "online", on = online && (own || !!pc?.features?.remote);
    return { id, label, own, on, open: own || (online && !!pc?.features),
      note: on ? t("Ready") : !online ? t("Offline") : pc?.features ? t("Remote is off. Tap to turn on.") : t("Install or update Paseo Office on that PC.") };
  });
  const listed = JSON.stringify(pcs);
  useEffect(() => { if (ready) tell({ type: "settings", pcs }); }, [ready, listed]);
  useEffect(() => {
    if (!ready || hidden || !connect || connect === followed || Math.abs(Date.now() - Number(connect)) > FOLLOW_MS) return;
    followed = connect;
    tell({ type: "connect" });
  }, [ready, hidden, connect]);
  function go(id: unknown) {
    const pc = known.find(other => other.id === id)?.pc;
    if (pc?.features?.remote) connectTo(pc, true);
    else pc?.openSettings("features");
  }

  async function askAdmin(install: boolean) {
    try { tell({ type: "admin", requested: install, ...await admin({ install }) }); }
    catch (error) { tell({ type: "admin", lost: true, error: install ? friendlyError(error) : undefined }); }
  }
  function message(value: unknown) {
    const { type, id, sdp, text, on, manual, quality, way, got, held, seq, items, session: of, display, old, why, action, rest: resting, name, transfer, piece, first, last, done, question } = (value ?? {}) as Message;
    const answered = (answer: object) => tell({ type: "answer", id, ...answer });
    const failed = (error: unknown) => tell({ type: "failed", id, message: friendlyError(error), offline: isTransportError(error) });
    if (type === "ready") { setReady(true); tell({ type: "settings", ...chosen, colors: paint, name: host.label }); }
    else if (type === "wake") wake({}).then(answered, failed);
    else if (type === "offer" && sdp) open({ sdp, quality: chosen.quality, viewer, old, why }).then(answered, failed);
    else if (type === "session") session.current = of;
    else if (type === "show" && of && display) show({ session: of, display }).then(answered, failed);
    else if (type === "blank") blank({ on: !!on }).then(answered, failed);
    else if (type === "rest" && of) rest({ session: of, quality: chosen.quality, rest: !!resting }).then(answered, failed);
    else if (type === "end" && of) void endOf({ session: of }).catch(() => {});
    else if (type === "relay") setRelay(id === undefined ? undefined : { id: String(id), quality: chosen.quality, old, why });
    else if (type === "up" && items) void send({ id: String(id), seq, got: got ?? 0, held, items }).catch(() => {
      // A failed batch may contain the only button release. Never retry clicks.
      if (items.length) tell({ type: "relayClosed", id, message: t("Input stream disconnected.") });
    });
    else if (type === "pc") go(id);
    else if (type === "leave") leave?.();
    // Without a question the page has taken back the one it asked.
    else if (type === "ask") setQuestion(question);
    else if (type === "wanted") {
      setWanted(!!on);
      if (on) tell({ type: "settings", names: named });
      // The other PC's list is already underneath this one. Keep an error visible for another try.
      else if (manual && fromList === "1" && !hidden) leave?.();
    }
    else if (type === "live") { if (seen.status === "ready" && named) void seen.save({ connected: seen.values.connected + 1 }, seen.revision); }
    else if (type === "typing") setTyping(!!on);
    else if (type === "quality" && quality && quality in QUALITIES) chosen.quality = quality;
    else if (type === "way" && way) chosen.way = way;
    else if (type === "clipboard") clipboard({ write: text }).then(answered, failed);
    else if (type === "file" && name && transfer) file({ id: transfer, name, piece: piece ?? "", first: !!first, last: !!last, done: !!done }).then(answered, failed);
    else if (type === "adminStatus" || type === "install") void askAdmin(type === "install");
    else if (type === "power" && action) power({ action }).catch(error => toast.error(friendlyError(error)));
    else if (type === "copy" && text) copyText(text).then(() => tell({ type: "copied" }), () => toast.error(t("Couldn't copy.")));
  }

  // The page's own keys sit on the phone's keyboard. Only what still covers the page is left free, as Paseo may have made room already.
  const { box, measure, top, covered } = useKeyboard(!hidden, () => { setOwnField(false); tell({ type: "keyboard", on: false }); });
  const [typing, setTyping] = useState(false), [ownField, setOwnField] = useState(false), [draft, setDraft] = useState("");
  useEffect(() => {
    if (!typing) return setOwnField(false);
    if (Platform.OS === "web") return;
    // Where the keyboard does not open for a page, a field of the app itself opens it.
    const timer = setTimeout(() => { if (top.current === null) setOwnField(true); }, KEYBOARD_MS);
    return () => clearTimeout(timer);
  }, [typing]);
  function submit() {
    tell(draft ? { type: "text", text: draft } : { type: "text", key: "Enter" });
    setDraft("");
  }

  function answer(yes: boolean, text?: string) {
    if (question) tell({ type: "asked", id: question.id, yes, text });
    setQuestion(undefined);
  }

  return <View ref={box} onLayout={measure} style={{ flex: 1, paddingBottom: covered, backgroundColor: colors.surface0 }}>
    <HtmlFrame ref={frame} html={html} fill scrollEnabled={false} onMessage={message}
      onError={event => toast.error(t("Remote screen error: {0}", event.message))} />
    {relay ? <Relay key={relay.id} {...relay} tell={tell} /> : null}
    {question && !hidden ? <AskRemote key={question.id} theme={theme} compact={layout.compact} question={question} answer={answer} /> : null}
    {ownField ? <View style={{ ...line, gap: 4, paddingLeft: 10, paddingRight: 4, paddingVertical: 4 }}>
      <TextInput autoFocus value={draft} onChangeText={setDraft} onSubmitEditing={submit} submitBehavior="submit" returnKeyType="send" autoCorrect={false} autoCapitalize="none"
        onKeyPress={({ nativeEvent }) => { if (nativeEvent.key === "Backspace" && !draft) tell({ type: "text", key: "Backspace" }); }}
        placeholder={t("Send text")} placeholderTextColor={colors.foregroundMuted}
        style={{ ...fieldStyle(theme, true, true), flex: 1 }} />
      <IconButton theme={theme} compact icon={draft ? "SendHorizontal" : "CornerDownLeft"} label={draft ? t("Send") : "Enter"} onPress={submit} />
    </View> : null}
  </View>;
}
