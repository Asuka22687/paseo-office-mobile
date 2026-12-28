/** Whole pictures on their way into the page, which takes only text. Hermes runs loops slowly, so its own btoa does it. */
export function toBase64(bytes: Uint8Array & { toBase64?(): string }): string {
  if (bytes.toBase64) return bytes.toBase64();
  let text = "";
  for (let at = 0; at < bytes.length; at += 8190) text += btoa(String.fromCharCode.apply(null, bytes.subarray(at, at + 8190) as unknown as number[]));
  return text;
}
