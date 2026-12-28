import { korean } from "../core/shared/words";
import { ko } from "./frames/words.ko";

/** A page of ours in the language of the app: its first script is kit/frames/words.js, which finds the words there. */
export const speaking = (page: string) => korean() ? page.replace("<script>", () => `<script>window.WORDS=${JSON.stringify(ko).replace(/</g, "\\u003c")}</script><script>`) : page;
