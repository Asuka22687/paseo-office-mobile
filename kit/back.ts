import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { BackHandler, Platform } from "react-native";
import { useInFront } from "./inside/swipe-guard";

export { useInFront };

// Keep the subscription order stable while typing, scrolling or updating a query.
// Returning false hands the event back to Paseo at the root of a screen.
export function useAndroidBack(wanted: boolean, back: () => void | boolean) {
  // A viewer left open behind a mail must not close itself instead of the mail.
  const enabled = useInFront() && wanted;
  const latest = useRef(back);
  const listener = useRef<ReturnType<typeof BackHandler.addEventListener> | null>(null);
  useLayoutEffect(() => { latest.current = back; }, [back]);
  const subscribe = () => {
    listener.current?.remove();
    listener.current = BackHandler.addEventListener("hardwareBackPress", () => latest.current() !== false);
  };
  useLayoutEffect(() => {
    if (!enabled || Platform.OS !== "android" || !BackHandler?.addEventListener) return;
    subscribe();
    return () => { listener.current?.remove(); listener.current = null; };
  }, [enabled]);
  // React Native dispatches newest first. The host installs its own listener in a parent effect.
  useEffect(() => {
    if (!enabled || !listener.current) return;
    const timer = setTimeout(() => { if (listener.current) subscribe(); }, 0);
    return () => clearTimeout(timer);
  }, [enabled]);
  // The host subscribes again when its workspace regains focus. Attach this to onTouchStart
  // so the screen being used always runs before the host closes the whole explorer.
  return () => { if (listener.current) subscribe(); };
}

// Only small navigation values live here. Never retain query results or rendered views.
export function useBackHistory<T>() {
  const [history] = useState(() => {
    const entries: T[] = [];
    return {
      push(value: T) {
        if (Platform.OS !== "android") return;
        if (entries.length === 50) entries.shift();
        entries.push(value);
      },
      pop: () => entries.pop(),
    };
  });
  return history;
}
