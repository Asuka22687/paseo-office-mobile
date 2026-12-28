import type { PluginTheme } from "../../../host/contract";
import { useRpc } from "../../../host/client";
import { SettingsAction, SettingsCard, SettingsInput, useToast } from "../../../host/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Text } from "react-native";
import { wcAccount } from "../shared";
import { Answers, Dialog } from "../../../kit/design/dialog";
import { type as sizes } from "../../../kit/design/look";
import { friendlyError } from "../../../kit/rpc-retry";
import { t } from "../../../core/shared/words";

/** The row in the settings that tells whose account the PC uses, and the dialog to change it. */
export function WindchillAccount({ theme, compact, user, onSaved }: { theme: PluginTheme; compact: boolean; user: string; onSaved(): void }) {
  const send = useRpc(wcAccount), toast = useToast(), client = useQueryClient(), [open, setOpen] = useState(false);
  // Kept out of React Query, which would remember a password it is given.
  const typed = useRef({ user, pass: "" });
  // What is still on its way keeps its answer for when the dialog is opened again.
  const show = (next: boolean) => { typed.current = { user, pass: "" }; if (!save.isPending) save.reset(); setOpen(next); };
  const save = useMutation({
    mutationFn: async () => {
      if (!typed.current.user.trim() || !typed.current.pass) throw Error(t("Enter both your username and password."));
      return send({ user: typed.current.user.trim(), pass: typed.current.pass });
    },
    retry: false,
    onError: error => { if (!open) toast.error(friendlyError(error)); },
    onSuccess: checked => {
      show(false);
      if (checked) toast.show(t("Signed in and saved"), { variant: "success" });
      else toast.show(t("Saved. Couldn't verify sign-in right now"), { variant: "warning" });
      // Somebody else may see other folders.
      void client.resetQueries({ queryKey: ["windchill"] });
      onSaved();
    },
  });
  const { colors: c } = theme, size = sizes(theme, compact);
  return <>
    <SettingsAction label={t("Windchill account")} hint={user || t("Not set")} actionLabel={user ? t("Replace") : t("Enter")} onPress={() => show(true)} />
    {open && <Dialog theme={theme} compact={compact} typing title={t("Windchill account")} close={() => show(false)}>
      <Text style={{ color: c.foregroundMuted, fontSize: size.text }}>{t("Saved on this PC only and kept across plugin updates.")}</Text>
      <SettingsCard>
        <SettingsInput label={t("Username")} initialValue={user} disabled={save.isPending} onChangeText={text => { typed.current.user = text; }} />
        <SettingsInput label={t("Password")} secureTextEntry disabled={save.isPending} onChangeText={text => { typed.current.pass = text; }} />
      </SettingsCard>
      {save.error && <Text accessibilityLiveRegion="polite" style={{ color: c.statusDanger, fontSize: size.text }}>{friendlyError(save.error)}</Text>}
      <Answers theme={theme} compact={compact} answers={[{ label: t("Cancel"), onPress: () => show(false) }, { label: save.isPending ? t("Checking sign-in") : t("Save"), tone: "accent", disabled: save.isPending, onPress: () => save.mutate() }]} />
    </Dialog>}
  </>;
}
