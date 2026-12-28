import { ko } from "./words.ko";

// The language of the screens and of what the PC says. The code has every text in English, and words.ko.ts the Korean one of each. Any other
// language gets English until it has a file of its own.

/** Where the language is read from. Until somebody tells, it is that of the device or the PC this runs on. */
let source = () => Intl.DateTimeFormat().resolvedOptions().locale;
export function speak(read: () => string) { source = read; }
/** Such as `ko` or `en-US`. */
export const language = () => source() || "en";
export const korean = () => /^ko\b/i.test(language());

/** Two texts that are alike in English and not in Korean are told apart by what follows `##`. It is never shown. */
const MARK = /##.*$/s;
/** `{0}` is the first of `args`. `{0|file|files}` is a word for one, and one for any other number of them. */
export const fill = (text: string, args: readonly unknown[]) => text.replace(/\{(\d)(?:\|([^|{}]*)\|([^|{}]*))?\}/g, (_, at: string, one?: string, many?: string) =>
  one === undefined ? String(args[+at]) : String(args[+at]).replace(/,/g, "") === "1" ? one : many!);

/** The Korean one, which the file that Paseo starts the server with leaves out (scripts/bundle.cjs). */
const inKorean = (text: string): string | undefined => (ko as typeof ko | undefined)?.[text];

/** A text in the language of the app. */
export const t = (text: string, ...args: unknown[]): string => fill((korean() ? inKorean(text) : undefined) ?? text.replace(MARK, ""), args);

/** Whether `said`, which may come from a PC that speaks the other language, has this text in it. */
export const says = (said: string, text: string) => said.includes(text.replace(MARK, "")) || said.includes(inKorean(text) ?? text);
