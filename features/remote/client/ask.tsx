import type { PluginTheme } from "../../../host/contract";
import { TextInput } from "../../../host/ui";
import { useState } from "react";
import { Text } from "react-native";
import { Answers, Dialog } from "../../../kit/design/dialog";
import { type } from "../../../kit/design/look";
import { fieldStyle } from "../../../kit/design/ui";
import { t } from "../../../core/shared/words";

/** A question of the remote page, asked in a dialog. */
export interface Question { id: number; title: string; text: string; label: string; danger?: boolean; write?: boolean }

export function AskRemote({ theme, compact, question, answer }: { theme: PluginTheme; compact: boolean; question: Question; answer(yes: boolean, text?: string): void }) {
  const size = type(theme, compact), [text, setText] = useState("");
  return <Dialog theme={theme} compact={compact} typing={question.write} title={question.title} close={() => answer(false)}>
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: size.name, lineHeight: size.name * 1.45 }}>{question.text}</Text>
    {question.write ? <TextInput autoFocus multiline value={text} onChangeText={setText} accessibilityLabel={t("Text to paste##2")} autoCorrect={false} autoCapitalize="none"
      style={{ ...fieldStyle(theme, compact), minHeight: 120, maxHeight: 240, paddingVertical: 12, textAlignVertical: "top" }} /> : null}
    <Answers theme={theme} compact={compact} answers={[{ label: t("Cancel"), onPress: () => answer(false) }, { label: question.label, tone: question.danger ? "danger" : "accent", onPress: () => answer(true, text) }]} />
  </Dialog>;
}
