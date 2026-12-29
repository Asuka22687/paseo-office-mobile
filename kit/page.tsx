import { HtmlFrame, type HtmlFrameProps } from "../host/ui";
import { useEffect } from "react";
import { Text, View } from "react-native";
import { t } from "../core/shared/words";
import { isDesk } from "./os";

/** Says why there is no page, also to whoever waits for it. */
function None({ onError }: HtmlFrameProps) {
  const message = t("This Paseo app can't show this yet. Open it in the standard Paseo app or in a browser.");
  useEffect(() => onError?.({ type: "load", message }), []);
  return <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}><Text style={{ color: "#888", textAlign: "center" }}>{message}</Text></View>;
}
/** A web page of ours in a screen: every viewer that draws by one goes through here. Once Paseo's app in Rust has a browser, this is HtmlFrame and the rest goes (docs/paseo-api.md). */
export const Page = isDesk ? None as unknown as typeof HtmlFrame : HtmlFrame;
