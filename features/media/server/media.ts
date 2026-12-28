import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { extensionOf, MEDIA_TYPES } from "../../../core/shared/file-types";
import type { mediaCloseRpc, MediaQuality, mediaOpenRpc, mediaReadRpc } from "../shared";
import type { Handler } from "../../../core/server/reads";
import { hostPath } from "../../../core/server/paths";
import { starting } from "../../../core/server/program";
import { t } from "../../../core/shared/words";

const bin = process.env.PASEO_FFMPEG_DIR || join(homedir(), "paseo-plugins", "ffmpeg", "bin");
const run = promisify(execFile);
const MiB = 1024 * 1024;
/** 12 Mbit/s: about 90 MB of mobile data a minute. Heavier files go out in 1080p unless asked otherwise. */
const AUTO_BYTES_PER_SECOND = 12e6 / 8;
const missing = () => t("FFmpeg and FFprobe are required on the PC. Check paseo-plugins\\ffmpeg\\bin.");
const unreadable = () => t("Couldn't read media. Check the file format and whether it's corrupted.");
// Restrict inputs to local media demuxers. Never follow network streams or playlists.
const input = ["-v", "error", "-protocol_whitelist", "file", "-format_whitelist",
  "mov,matroska,webm,avi,asf,mpeg,mpegts,mp3,aac,wav,flac,ogg,amr,aiff,caf"];

interface Stream { start_time?: string; duration?: string; codec_type: string; codec_name?: string; profile?: string; level?: number; pix_fmt?: string; field_order?: string; disposition?: { attached_pic?: number } }

/** The codec name for playing this picture unchanged in a web view; null when it has to be converted. */
function playable(stream: Stream | undefined, format = "") {
  const { codec_name: codec, profile = "", level = 0, pix_fmt: pixels = "", field_order: order = "progressive" } = stream ?? {};
  if (!/mov|matroska/.test(format) || !/^(progressive|unknown)$/.test(order) || level <= 0) return null;
  const h264 = { "Constrained Baseline": "42E0", Baseline: "4200", Main: "4D40", High: "6400" }[profile];
  if (codec === "h264" && h264 && /^yuvj?420p$/.test(pixels)) return `avc1.${h264}${level.toString(16).padStart(2, "0").toUpperCase()}`;
  // Many phones record HEVC. The player asks for a conversion when its web view cannot show it.
  const hevc = { Main: "1.6", "Main 10": "2.4" }[profile];
  return codec === "hevc" && hevc ? `hvc1.${hevc}.L${level}.B0` : null;
}

/** For a file that does not tell, as what browsers record: read from one end to the other. */
async function lengthOf(path: string) {
  const { stdout } = await run(join(bin, "ffmpeg.exe"), ["-nostdin", ...input, "-i", path, "-map", "0:V?", "-map", "0:a?", "-c", "copy", "-f", "null", "-progress", "pipe:1", "-"],
    { windowsHide: true, timeout: 15000 }).catch(() => ({ stdout: "" }));
  return Number(/.*out_time_us=(\d+)/s.exec(stdout)?.[1]) / 1e6;
}

let known: { key: string; info: ReturnType<typeof look> } | undefined;
/** What the file is and how it goes out. Each jump in it asks for the same again. */
function probe(path: string, { bytes, revision }: { bytes: number; revision: string }, wanted: MediaQuality) {
  const key = [path, revision, wanted].join("|");
  if (known?.key !== key) {
    const info = look(path, bytes, wanted);
    known = { key, info };
    info.catch(() => { if (known?.info === info) known = undefined; });
  }
  return known.info;
}
async function look(path: string, bytes: number, wanted: MediaQuality) {
  const { stdout } = await run(join(bin, "ffprobe.exe"), [...input, "-show_entries",
    "format=start_time,duration,format_name:stream=start_time,duration,codec_type,codec_name,profile,level,pix_fmt,field_order:stream_disposition=attached_pic", "-of", "json", path],
    { windowsHide: true, timeout: 12000 }).catch(async error => {
      if (error.code === "ENOENT") throw Error(missing());
      // A file in use says so itself.
      await (await open(path, "r")).close();
      throw Error(unreadable());
    });
  const info: { format?: { start_time?: string; duration?: string; format_name?: string }; streams?: Stream[] } = JSON.parse(stdout);
  const duration = Number(info.format?.duration) || await lengthOf(path);
  const picture = info.streams?.find(s => s.codec_type === "video" && !s.disposition?.attached_pic);
  const audio = info.streams?.find(s => s.codec_type === "audio");
  if (!(picture || audio) || !Number.isFinite(duration) || duration <= 0) throw Error(unreadable());
  const video = !!picture;
  const same = playable(picture, info.format?.format_name);
  const light = bytes / duration <= AUTO_BYTES_PER_SECOND;
  const quality: Exclude<MediaQuality, "auto"> = wanted === "saver" ? wanted : same && (wanted === "source" || (wanted === "auto" && light)) ? "source" : "high";
  const codecs = [video && { source: same, high: "avc1.64002A", saver: "avc1.42C01F" }[quality], audio && "mp4a.40.2"].filter(Boolean).join(", ");
  // A player waits for sound as long as more may come, and does not begin without any.
  const zero = Number(info.format?.start_time) || 0, from = (s?: Stream) => (Number(s?.start_time) || zero) - zero, to = (s?: Stream) => from(s) + Number(s?.duration);
  const silence = to(picture) - to(audio) > 0.1 ? { sound: from(audio), from: to(audio), to: to(picture) } : undefined;
  return { video, duration, quality, silence, mime: (video ? "video" : "audio") + '/mp4; codecs="' + codecs + '"' };
}

type Chunk = { data: string; done: boolean };
type Player = {
  path: string;
  revision: string;
  source: AsyncGenerator<Chunk>;
  next?: Promise<IteratorResult<Chunk>>;
  abort: AbortController;
  timer?: ReturnType<typeof setTimeout>;
  index: number;
  last?: Chunk;
};
const players = new Map<string, Player>();
let closed = false;

function expire(session: string, player: Player, delay: number) {
  clearTimeout(player.timer);
  player.timer = setTimeout(() => release(session), delay);
}

/** Gets the next chunk ready while the one before is on its way, and the first while the phone hears that the file is open. */
function ahead(player: Player) {
  player.next = player.source.next();
  // Whoever asks for it hears of a failure.
  player.next.catch(() => {});
}

function release(id: string) {
  const player = players.get(id);
  if (!player) return false;
  clearTimeout(player.timer);
  players.delete(id);
  player.abort.abort();
  void player.source.return(undefined).catch(() => {});
  return true;
}

export function closePlayers() {
  closed = true;
  for (const id of players.keys()) release(id);
}

export const closeMedia: Handler<typeof mediaCloseRpc> = async ({ session }) => release(session);

async function* original(path: string, bytes: number, signal: AbortSignal) {
  for await (const part of createReadStream(path, { highWaterMark: 768 * 1024, signal })) {
    bytes -= part.length;
    yield { data: part.toString("base64"), done: bytes === 0 };
  }
}

const fit = (long: number, short: number) =>
  `scale=w='min(iw,if(gte(iw,ih),${long},${short}))':h='min(ih,if(gte(iw,ih),${short},${long}))':force_original_aspect_ratio=decrease:force_divisible_by=2`;
const x264 = ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast"];
const PICTURE = {
  source: ["-c:v", "copy"],
  high: ["-vf", fit(1920, 1080), "-fpsmax", "60", ...x264, "-profile:v", "high", "-level:v", "4.2",
    "-crf", "18", "-maxrate", "10M", "-bufsize", "10M", "-g", "60"],
  saver: ["-vf", fit(1280, 720) + ",fps=30", ...x264, "-threads:v", "4", "-profile:v", "baseline", "-level:v", "3.1",
    "-crf", "23", "-maxrate", "1500k", "-bufsize", "1500k", "-g", "30"],
};

/** Where the sound begins and ends, and the picture ends, in seconds, if that goes on without it. */
type Silence = { sound: number; from: number; to: number } | undefined;

// Backpressure on stdout suspends the encoder when the phone stops requesting data.
// One continuous run keeps AAC and video timestamps aligned across RPC boundaries. Times stay those
// of the file: an unchanged picture can only begin at the key frame before `start`.
async function* stream(path: string, start: number, video: boolean, quality: keyof typeof PICTURE, hevc: boolean, silence: Silence, signal: AbortSignal) {
  // Read beside the picture, sound that is over is known to be, and not only at the end of the file.
  const file = ["-ss", String(start), "-i", path];
  const child = await starting(() => spawn(join(bin, "ffmpeg.exe"), [
    "-nostdin", ...input, "-threads", "4", "-copyts", "-start_at_zero", ...file, ...(silence ? [...input, ...file] : []),
    ...(video ? ["-map", "0:V:0", ...PICTURE[quality], ...(quality === "source" && hevc ? ["-tag:v", "hvc1"] : [])] : []),
    "-map", silence ? "1:a:0" : "0:a:0?", ...(silence ? ["-af", `apad=whole_dur=${Math.max(0, silence.to - Math.max(start, silence.sound))}`
      // Without any sound before it, it would begin at zero.
      + (start > silence.from - 0.1 ? `,asetpts=N/SR/TB+${start}/TB` : "")] : []), "-c:a", "aac", "-ac", "2", "-ar", "48000", "-b:a", quality === "saver" ? "128k" : "192k",
    "-map_metadata", "-1", "-map_chapters", "-1",
    "-movflags", "+empty_moov+default_base_moof+frag_keyframe+frag_discont+negative_cts_offsets",
    "-frag_duration", "1000000", "-f", "mp4", "pipe:1",
  ], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true, signal }));
  const result = new Promise<string | null>(resolve => {
    child.on("error", error => resolve((error as NodeJS.ErrnoException).code === "ENOENT" ? missing() : unreadable()));
    child.on("close", code => resolve(code === 0 ? null : unreadable()));
  });
  try {
    // Keep replies well below the frame's 4 MB cap, even after base64 encoding.
    const block = (!video ? 24 : quality === "saver" ? 128 : 768) * 1024;
    let parts: Buffer[] = [], length = 0, since = Date.now();
    for await (const part of child.stdout) {
      parts.push(part);
      length += part.length;
      // A silent or mostly static clip may take minutes of footage to fill 128 KB.
      if (length < block && Date.now() - since < 250) continue;
      yield { data: Buffer.concat(parts).toString("base64"), done: false };
      parts = [];
      length = 0;
      since = Date.now();
    }
    const error = await result;
    if (error) throw Error(error);
    yield { data: Buffer.concat(parts).toString("base64"), done: true };
  } finally {
    if (child.exitCode === null) child.kill();
  }
}

async function revision(path: string) {
  const file = await stat(path);
  if (!file.isFile() || !file.size) throw Error(t("Empty or unplayable file."));
  return { bytes: file.size, revision: [file.ino, file.size, file.mtimeMs].join("/") };
}

export const openMedia: Handler<typeof mediaOpenRpc> = async ({ path: source, mode, start, quality }) => {
  const path = hostPath(source);
  const mime = MEDIA_TYPES.get(extensionOf(path));
  if (!mime) throw Error(t("Unsupported media format."));
  const file = await revision(path);
  const direct = mode === "original" || (mode === "auto" && file.bytes <= 6 * MiB);
  if (direct && file.bytes > 32 * MiB) throw Error(t("Large file streaming isn't supported in this device's WebView."));
  const { silence, ...info } = direct ? { video: mime.startsWith("video"), mime, duration: null, quality: "source" as const, silence: undefined } : await probe(path, file, quality);
  if (start && (!info.duration || start >= info.duration)) throw Error(t("Playback position is out of range."));
  if (closed || players.size >= 6) throw Error(t("Close an open media tab and try again."));
  const session = randomUUID();
  const abort = new AbortController();
  const player: Player = {
    path, revision: file.revision, index: -1, abort,
    source: direct ? original(path, file.bytes, abort.signal) : stream(path, start, info.video, info.quality, info.mime.includes("hvc1"), silence, abort.signal),
  };
  players.set(session, player);
  ahead(player);
  expire(session, player, 30_000);
  return { session, bytes: file.bytes, ...info };
};

export const readMedia: Handler<typeof mediaReadRpc> = async ({ session, index }) => {
  const player = players.get(session);
  if (!player) return { data: "", done: true, expired: true };
  // Only one read at a time. A relay retry must return the same bytes.
  if (index === player.index && player.last) return player.last;
  if (index !== player.index + 1 || player.last?.done) throw Error(t("Invalid media request order."));
  // A sleeping disk or a jump far into a big file can take longer than one request of the phone, which then asks again.
  expire(session, player, 90_000);
  try {
    if ((await revision(player.path)).revision !== player.revision) throw Error(t("File has changed. Reopen it."));
    const next = (await player.next)!;
    if (next.done) throw Error(unreadable());
    player.index = index;
    player.last = next.value;
    if (!next.value.done) ahead(player);
    expire(session, player, next.value.done ? 30_000 : 90_000);
    return next.value;
  } catch (error) {
    release(session);
    throw error;
  }
};
