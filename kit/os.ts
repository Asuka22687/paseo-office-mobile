import { Platform } from "react-native";

/** What the app runs in is asked here alone. A page in a browser: of Paseo's app on a computer, or of the web. */
export const isWeb = Platform.OS === "web";
export const isAndroid = Platform.OS === "android", isIos = Platform.OS === "ios";
/** A window of the computer without a browser: Paseo's app in Rust (GPUI). It has a mouse, and nothing that draws a page. */
export const isDesk = ["windows", "macos", "linux"].includes(Platform.OS);
export const hasMouse = isWeb || isDesk;
