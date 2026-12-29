import type { PluginTheme } from "../../../host/contract";
import { useRpc } from "../../../host/client";
import { TextInput, useToast } from "../../../host/ui";
import { useMemo, useState } from "react";
import { Text, View } from "react-native";
import { Answers, Dialog } from "../../../kit/design/dialog";
import { line, type } from "../../../kit/design/look";
import { useMenu } from "../../../kit/design/menu";
import { fieldStyle, IconButton } from "../../../kit/design/ui";
import { Wheels } from "../../../kit/design/wheel";
import { friendlyError } from "../../../kit/rpc-retry";
import { t } from "../../../core/shared/words";
import { type Repeat, repeats, sendLaterRpc, type When } from "../shared";
import { dayName, timeAhead } from "../../../core/shared/dates";
import { cronOf, firstOf } from "../shared/when";

/** So many days can be turned to. What is further away can be typed. */
const DAYS = 60, STEP = 5, MINUTE = 60_000;
export const EACH: Record<Repeat, () => string> = { once: () => t("Once"), daily: () => t("Every day"), weekdays: () => t("Weekdays"), weekly: () => t("Every week") };

/** That it will be sent, and when. */
const plain = ({ at, repeat }: When, now: number) => repeat === "once" ? t("Will be sent {0}", timeAhead(at, now)) : t("Will be sent {0} from {1}", EACH[repeat]().toLowerCase(), timeAhead(at, now));
/** Has the PC keep a message for a conversation, by the clock of this device. */
export function useBook(agent: string) {
  const send = useRpc(sendLaterRpc), toast = useToast();
  return async (text: string, when: When) => {
    try {
      await send({ agent, text, ...when, cron: cronOf(when), zone: Intl.DateTimeFormat().resolvedOptions().timeZone });
      toast.show(plain(when, Date.now()));
      return true;
    } catch (error) { toast.error(friendlyError(error)); return false; }
  };
}

const two = (value: number) => String(value).padStart(2, "0");
/** What is to be sent and when, in one window. */
export function Booking({ theme, compact, agent, text, when, close, sent }: { theme: PluginTheme; compact: boolean; agent: string; text: string; when: When | null; close(): void; sent(): void }) {
  const book = useBook(agent), menus = useMenu(theme, compact), [words, setWords] = useState(text), [busy, setBusy] = useState(false), [repeat, setRepeat] = useState<Repeat>(when?.repeat ?? "once");
  const now = useMemo(() => Date.now(), []), days = useMemo(() => Array.from({ length: DAYS }, (_, day) => { const date = new Date(now); date.setHours(0, 0, 0, 0); date.setDate(date.getDate() + day); return date; }), [now]);
  const [at, setAt] = useState(() => { const first = new Date(when?.at ?? now + 60 * MINUTE); first.setMinutes(Math.ceil(first.getMinutes() / STEP) * STEP, 0, 0); return first.getTime(); });
  const chosen = { at: firstOf({ at, repeat }, now), repeat }, date = new Date(at), day = Math.max(0, days.findLastIndex(one => one.getTime() <= at)), past = chosen.at <= Date.now(), size = type(theme, compact);
  const change = (work: (date: Date) => void) => setAt(at => { const next = new Date(at); work(next); return next.getTime(); });
  const save = async () => { setBusy(true); if (await book(words.trim(), chosen)) { sent(); close(); } else setBusy(false); };
  return <Dialog {...{ theme, compact, close }} typing title={t("Send later")}>
    <TextInput value={words} onChangeText={setWords} autoFocus={!text} multiline placeholder={t("What to say")} placeholderTextColor={theme.colors.foregroundMuted} accessibilityLabel={t("What to say")}
      style={{ ...fieldStyle(theme, compact), maxHeight: 120, textAlignVertical: "top" }} />
    <Wheels {...{ theme, compact }} columns={[
      ...repeat === "daily" || repeat === "weekdays" ? [] : [{ name: t("Day"), share: 2, rows: days.map(one => dayName(one.getTime(), now)), at: day, turn: (to: number) => change(next => next.setFullYear(days[to].getFullYear(), days[to].getMonth(), days[to].getDate())) }],
      { name: t("Hour"), rows: Array.from({ length: 24 }, (_, hour) => two(hour)), at: date.getHours(), turn: to => change(next => next.setHours(to)) },
      { name: t("Minute"), rows: Array.from({ length: 60 / STEP }, (_, step) => two(step * STEP)), at: Math.floor(date.getMinutes() / STEP), turn: to => change(next => next.setMinutes(to * STEP)) },
    ]} />
    <View style={{ ...line, justifyContent: "space-between" }}>
      <Text style={{ flexShrink: 1, fontSize: size.text, color: past ? theme.colors.statusDanger : theme.colors.foregroundMuted }}>{past ? t("That time has passed.") : plain(chosen, now)}</Text>
      <IconButton {...{ theme, compact }} icon="Repeat" showLabel label={EACH[repeat]()} name={t("Repeat: {0}", EACH[repeat]())}
        onPress={event => menus.open(t("Repeat"), event, [repeats.map(one => ({ id: one, label: EACH[one](), icon: "Repeat", current: one === repeat, onSelect: () => setRepeat(one) }))])} />
    </View>
    <Answers {...{ theme, compact }} answers={[{ label: t("Cancel"), onPress: close }, { label: t("Schedule"), tone: "accent", disabled: busy || past || !words.trim(), onPress: () => void save() }]} />
    {menus.view}
  </Dialog>;
}
