import type { useSettings } from "../host/client";
import { SettingsAction, SettingsCard, SettingsSwitch } from "../host/ui";
import type { ReactNode } from "react";
import type { ZodType } from "zod";
import { t } from "../core/shared/words";

/** One switch for each setting, or what to do when they cannot be read. `below` puts a row under one of them. */
export function Switches<Key extends string>({ state, labels, hints, problems, below, children }: {
  state: ReturnType<typeof useSettings<ZodType<Record<Key, boolean>>>>;
  labels: Record<Key, string>; hints?: Record<Key, string>; children?: ReactNode;
  problems?: Partial<Record<Key, string>>; below?: Partial<Record<Key, ReactNode>>;
}) {
  if (state.status==="loading") return null;
  // Where another device was first or the PC did not hear of it, the switch has to show how it is, and Paseo takes no change of an older reading.
  const turn=async (values: Record<Key, boolean>, revision: string) => { if (!await state.save(values,revision)) await state.reload(); };
  return <SettingsCard>
    {state.status==="ready" ? (Object.keys(labels) as Key[]).flatMap(key=>[
      <SettingsSwitch key={key} label={labels[key]} hint={hints?.[key]} error={problems?.[key]} value={state.values[key]} disabled={state.saving}
        onValueChange={value=>void turn({...state.values,[key]:value},state.revision)}/>,
      below?.[key],
    ]) : <SettingsAction label={t("Couldn't load settings")} error={state.error}
      actionLabel={state.status==="invalid"?t("Reset"):t("Retry")}
      onPress={()=>void(state.status==="invalid"?state.reset():state.reload())}/>}
    {state.status==="ready" && children}
  </SettingsCard>;
}
