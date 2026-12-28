import { useSettings } from "../../../host/client";
import { SettingsAction, SettingsCard, SettingsSection } from "../../../host/ui";
import { useState } from "react";
import { Switches } from "../../../kit/switches";
import { display, type Field } from "../shared";
import { t } from "../../../core/shared/words";

const labels:Record<Field,string>={
  cpu:"CPU", ram:"RAM", disk:t("Disk"), gpu:"GPU", memory:t("Graphics memory (dedicated or shared)"),
  encoder:t("Video encode"), decoder:t("Video decode"), network:t("Network (down/up)"),
};

export function MonitorSettings() {
  const state=useSettings(display), [open,setOpen]=useState(false);
  if (state.status==="loading") return null;
  const shown=state.status==="ready" ? (Object.keys(labels) as Field[]).filter(key=>state.values[key]) : [];
  return <SettingsSection title={t("Monitor items")} info={t("Shown in sidebar")}>
    {state.status==="ready" && <SettingsCard>
      <SettingsAction label={t("{0} shown", shown.length)} hint={shown.map(key=>labels[key].replace(/ \(.*/,"")).join(" · ")} actionLabel={open?t("Collapse"):t("Choose")} onPress={()=>setOpen(!open)}/>
    </SettingsCard>}
    {(open || state.status!=="ready") && <Switches state={state} labels={labels}>
      <SettingsAction label={t("Restore defaults")} actionLabel={t("Reset")} disabled={state.status==="ready"&&state.saving}
        onPress={()=>void(state.status==="ready"&&state.reset())} error={state.status==="ready"?state.saveError:null}/>
    </Switches>}
  </SettingsSection>;
}
