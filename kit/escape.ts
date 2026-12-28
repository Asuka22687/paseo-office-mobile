import { useActionHandler, useActionScope } from "../host/client";
import { isWeb } from "./web";

/** The action behind `useEscape`, and the scope that it is asked for in. */
export const LEAVE = "leave";

/**
 * Escape on a computer. Paseo stops the AI with it wherever no text is typed, before the page hears of the key, so it is asked
 * for as a shortcut. Who began to want it last comes first, and returning false hands it on, in the end to Paseo.
 */
export function useEscape(wanted: boolean, leave: () => void | boolean) {
  const active = wanted && isWeb, scope = useActionScope(LEAVE, { active });
  useActionHandler(LEAVE, () => leave() === false ? { handled: false } : undefined, { enabled: active, scope });
}
