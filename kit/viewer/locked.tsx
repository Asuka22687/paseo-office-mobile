import type { PluginTheme } from "../../host/contract";
import { useRpc } from "../../host/client";
import { Icon, TextInput, useToast } from "../../host/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Platform, Text, type TextStyle, View } from "react-native";
import { fileNameOf } from "../../core/shared/file-types";
import { documentLockRpc, documentShowRpc } from "../../core/shared/office";
import { useFarScreen } from "../far-screen";
import { Answers } from "../design/dialog";
import { blockColors, corner, line, TOUCH, type } from "../design/look";
import { friendlyError, isTransportError, withRetry } from "../rpc-retry";
import { Centered, ErrorView, IconButton, LoadingView } from "../design/ui";
import { t } from "../../core/shared/words";

/** The box around the field shows the focus' place already; browsers draw another one. */
const noOutline = (Platform.OS === "web" ? { outlineStyle: "none", outlineWidth: 0 } : {}) as TextStyle;

/**
 * What a document that did not open shows. One locked with a password asks for it. One with a sensitivity label opens like any other as far as the label lets this user take its contents
 * out. Where it does not, and for PDFs, the PC's own program is what is left: on its screen, and from afar where a feature shows that.
 */
export function LockedDocument({ theme, compact, host, path, error, tried, onPassword, onRetry }: {
  theme: PluginTheme; compact: boolean; host: { id: string }; path: string; error: unknown;
  /** A password was typed already, so `error` is about that one. */
  tried?: boolean;
  onPassword(password: string): void;
  onRetry(): void;
}) {
  const ask = useRpc(documentLockRpc), lost = isTransportError(error);
  const lock = useQuery({ queryKey: ["document-lock", host.id, path], queryFn: () => withRetry(() => ask({ path })), enabled: !lost, gcTime: 0, retry: false });
  if (!lost && lock.isPending) return <LoadingView theme={theme} />;
  if (lock.data?.lock === "password") return <PasswordForm theme={theme} compact={compact} name={fileNameOf(path)} problem={tried ? friendlyError(error) : ""} onPassword={onPassword} />;
  if (lock.data?.lock === "label") return <OnPc theme={theme} compact={compact} host={host.id} path={path} problem={friendlyError(error)} onRetry={onRetry} />;
  return <ErrorView theme={theme} icon="FileX" message={friendlyError(error)} onRetry={onRetry} />;
}

function PasswordForm({ theme, compact, name, problem, onPassword }: { theme: PluginTheme; compact: boolean; name: string; problem: string; onPassword(password: string): void }) {
  const { colors } = theme, size = type(theme, compact), [text, setText] = useState(""), [shown, setShown] = useState(false);
  const open = () => { if (text) onPassword(text); };
  return <Centered>
    <Icon name="Lock" size={28} color={colors.foregroundMuted} />
    <Text style={{ color: colors.foreground, fontSize: size.title, fontWeight: "600", textAlign: "center" }}>{t("This file is password protected")}</Text>
    <Text style={{ color: colors.foregroundMuted, fontSize: size.text, textAlign: "center" }}>{name}</Text>
    <View style={{ width: "100%", maxWidth: 360, gap: 10 }}>
      <View style={{ ...line, borderRadius: compact ? corner.card : corner.button, backgroundColor: blockColors(colors).rest }}>
        <TextInput autoFocus value={text} onChangeText={setText} onSubmitEditing={open} secureTextEntry={!shown} accessibilityLabel={t("Document password")}
          placeholder={t("Document password")} placeholderTextColor={colors.foregroundMuted} autoCorrect={false} autoCapitalize="none" autoComplete="off" returnKeyType="go"
          style={{ flex: 1, minHeight: TOUCH, paddingHorizontal: 12, fontSize: size.title, color: colors.foreground, ...noOutline }} />
        <IconButton theme={theme} compact={compact} icon={shown ? "EyeOff" : "Eye"} label={shown ? t("Hide password") : t("Show password")} onPress={() => setShown(!shown)} />
      </View>
      {problem ? <Text style={{ color: colors.statusDanger, fontSize: size.text }}>{problem}</Text> : null}
      <Answers theme={theme} compact={compact} answers={[{ label: t("Open"), tone: "accent", disabled: !text, onPress: open }]} />
    </View>
  </Centered>;
}

function OnPc({ theme, compact, host, path, problem, onRetry }: { theme: PluginTheme; compact: boolean; host: string; path: string; problem: string; onRetry(): void }) {
  const { colors } = theme, size = type(theme, compact), toast = useToast(), show = useRpc(documentShowRpc), [busy, setBusy] = useState(false);
  const { pc, far, see } = useFarScreen(host), seen = see && far;
  async function open() {
    setBusy(true);
    try {
      await show({ path });
      // The session starts while Office does.
      if (see) see();
      else toast.show(t("Opened on PC screen"), { variant: "success" });
    } catch (error) { toast.error(friendlyError(error)); }
    finally { setBusy(false); }
  }
  return <Centered>
    <Icon name="ShieldCheck" size={28} color={colors.foregroundMuted} />
    <Text style={{ color: colors.foreground, fontSize: size.title, fontWeight: "600", textAlign: "center" }}>{t("Couldn't open sensitivity-labeled document")}</Text>
    <Text style={{ color: colors.foregroundMuted, fontSize: size.text, textAlign: "center", maxWidth: 380 }}>{t("{0}\nOpen it on your PC to view it with its allowed permissions.{1}", problem, far && !seen ? "\n" + far.off : "")}</Text>
    <IconButton theme={theme} compact icon={seen?.icon ?? "ExternalLink"} label={seen?.label ?? t("Open on PC")} showLabel tone="accent" disabled={busy} onPress={() => void open()} />
    <IconButton theme={theme} compact={compact} icon="RotateCw" label={t("Retry")} showLabel onPress={onRetry} />
    {!far || seen || !pc ? null : <IconButton theme={theme} compact={compact} icon="Settings" label={far.turnOn} showLabel onPress={() => pc.openSettings("features")} />}
  </Centered>;
}
