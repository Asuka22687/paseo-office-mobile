import { type PluginClientContext, type PluginComposerPillItemProps, type PluginTimelineItemProps, useAgent, useComposers, useRpc } from "../../../host/client";
import { ComposerPill, Icon, useToast } from "../../../host/ui";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import type { z } from "zod";
import { line, type } from "../../../kit/design/look";
import { friendlyError } from "../../../kit/rpc-retry";
import { t } from "../../../core/shared/words";
import { timeAhead } from "../../../core/shared/dates";
import { limitIn } from "../../../core/shared/limit";
import { goOnRpc, sendLaterRpc, LATER, type waiting, type When, whenOf } from "../shared";
import { cronOf } from "../shared/when";
import { Booking, scheduled } from "./booking";

/**
 * Stands over the message box of each conversation in sight. A time chosen in the + menu comes into the box as something attached: it is taken
 * out again, and what is typed there is sent then. Paseo's own pill shows what is to come. This one shows only what could be: to go on
 * after the limit, where that does not happen by itself.
 */
export const laterPill = (client: PluginClientContext) => function Later({ theme, layout: { compact }, agentId }: PluginComposerPillItemProps) {
  const [composer] = useComposers({ agentId }), limit = limitIn(useAgent(agentId, agent => agent.metadata)), stopped = useAgent(agentId, agent => agent.status === "error"), goOn = useRpc(goOnRpc), toast = useToast();
  const send = useRpc(sendLaterRpc), [asked, setAsked] = useState<{ when: When | null; text: string } | null>(null), chosen = composer?.attachments.find(({ sourceId }) => sourceId === LATER)?.item.id;
  async function book(words: string, when: When) {
    const original = asked?.text ?? words;
    try {
      await send({ agent: agentId, text: words.trim(), ...when, cron: cronOf(when), zone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    } catch (error) { toast.error(friendlyError(error)); return false; }
    // The hook holds a snapshot. Only clear the draft we actually scheduled.
    const [current] = client.composers({ agentId });
    if (current && current.prompt === original) current.setPrompt("");
    toast.show(scheduled(when, Date.now()));
    return true;
  }
  useEffect(() => {
    if (!composer || chosen === undefined) return;
    composer.removeAttachment({ sourceId: LATER, itemId: chosen });
    const when = whenOf(chosen), text = composer.prompt;
    if (when && text.trim()) void book(text, when);
    else setAsked({ when, text });
  }, [chosen]);
  const now = Date.now(), renews = limit && stopped && !limit.at && limit.until > now && limit.until;
  return <>
    {!!renews && <ComposerPill icon="AlarmClock" label={t("Continue {0}", timeAhead(renews, now))} title={t("Continue after the usage limit")}
      onPress={() => goOn({ agent: agentId, limit }).then(() => {}, error => toast.error(friendlyError(error)))} />}
    {asked && <Booking {...{ theme, compact, book, ...asked }} close={() => setAsked(null)} />}
  </>;
};

/** Below what the limit has stopped: that nothing of it is lost, and when it goes on. */
export function Waiting({ theme, layout, item: { data: { at, said } }, timestamp }: PluginTimelineItemProps<z.output<typeof waiting>>) {
  const color = theme.colors.foregroundMuted, time = timeAhead(at, timestamp.getTime());
  return <View style={{ ...line, gap: 6 }}>
    <Icon name="AlarmClock" size={14} color={color} />
    <Text style={{ flexShrink: 1, fontSize: type(theme, layout.compact).small, color }}>{said ? t("Will continue {0}, with the {1} {1|message|messages} sent since", time, said) : t("Will continue {0}", time)}</Text>
  </View>;
}
