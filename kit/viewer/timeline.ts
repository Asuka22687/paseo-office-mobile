import { conversionSeconds, type ViewerKind } from "../../core/shared/viewers";
import { fileSize } from "../design/ui";
import { t } from "../../core/shared/words";

const MB = 1048576;
type Stage = "source" | "checking" | "queued" | "converting" | "mesh" | "opening" | "transfer" | "drawing";
type Bytes = { received: number; total: number };
const amount = (n: number) => (n / MB).toFixed(1);

// Large STEP assemblies in the host cache sent about 10–13% of their source size.
// Refine this with the actual payload sent to this device, including gzip fallback.
const STEP_RATIO = 0.125;
let lastStep: { host: string; ratio: number } | undefined;
let lastLink: { host: string; rate: number; at: number } | undefined;

export class CadTimeline {
  private started = Date.now();
  private since = this.started;
  private queueSince = 0;
  private waited = 0;
  private lastByte = this.started;
  private stage: Stage = "source";
  private label: string;
  private ahead = "";
  private bytes?: Bytes;
  private sourceBytes = 0;
  private conversion = 0;
  private delivery = 0;
  private percent = 0;
  private readonly rate: number;
  private readonly stepRatio: number;

  /** `fetching` is what it says while the PC gets the file from elsewhere. */
  constructor(private host: string, private kind: ViewerKind, sourceBytes = 0, label = t("Checking file"), private fetching = t("Downloading source to PC")) {
    this.label = label;
    const defaultRate = kind === "step" ? MB : 2 * MB;
    this.rate = lastLink?.host === host && this.started - lastLink.at < 10 * 60_000
      ? lastLink.rate : defaultRate;
    this.stepRatio = lastStep?.host === host ? lastStep.ratio : STEP_RATIO;
    this.forecast(sourceBytes);
    if (sourceBytes > 0) this.bytes = { received: 0, total: sourceBytes };
  }

  private forecast(size: number) {
    this.sourceBytes = size;
    this.conversion = conversionSeconds(this.kind, size);
    const ratio = this.kind === "step" ? this.stepRatio : 1;
    this.delivery = Math.max(1, size * ratio / this.rate);
  }

  private enter(stage: Stage, label: string) {
    const now = Date.now();
    // Waiting belongs in the clock but does not advance the model itself.
    if (stage === "queued" && this.stage !== "queued") this.queueSince = now;
    if (stage !== "queued" && this.stage === "queued") this.waited += now - this.queueSince;
    this.stage = stage;
    this.label = label;
    this.since = this.lastByte = now;
    this.bytes = undefined;
  }

  source(bytes: Bytes) {
    if (this.stage !== "source" || bytes.total <= 0) return;
    if (bytes.received !== this.bytes?.received) this.lastByte = Date.now();
    this.bytes = bytes;
    this.forecast(bytes.total);
  }

  checking() {
    this.enter("checking", t("Checking file"));
  }

  prepare(status: { phase: "checking" | "queued" | "converting" | "mesh" | "ready"; elapsed: number;
    estimate: number; meshBytes?: number; sourceBytes?: number; ahead?: string }) {
    if (status.sourceBytes) this.forecast(status.sourceBytes);
    if (status.phase === "ready" || status.phase === "checking") return;
    const mesh = status.meshBytes ? " · " + fileSize(status.meshBytes) : "";
    this.ahead = status.ahead ?? "";
    this.enter(status.phase, status.phase === "queued" ? t("Waiting in queue") :
      this.kind === "dwg" ? t("Converting drawing on PC") :
      status.phase === "mesh" ? t("Building 3D model on PC{0}", mesh) : t("Converting STEP on PC"));
    // A prefetched conversion may have started before the viewer was opened.
    this.since -= status.elapsed * 1000;
    this.conversion = status.estimate;
  }

  opening(bytes: number) {
    this.enter("opening", t("Opening view"));
    this.delivery = bytes / this.rate;
  }

  transfer(total: number) {
    this.enter("transfer", this.kind === "step" ? t("Downloading detailed model") : t("Downloading drawing"));
    this.bytes = { received: 0, total };
  }

  received(value: number) {
    const b = this.bytes;
    if (this.stage !== "transfer" || !b || !Number.isFinite(value) || value <= b.received || value > b.total) return;
    this.lastByte = Date.now();
    b.received = value;
    if (value !== b.total) return;
    const seconds = (this.lastByte - this.since) / 1000;
    if (this.kind === "step" && this.sourceBytes >= 8 * MB) {
      const actual = value / this.sourceBytes;
      if (actual > 0 && actual <= 1) lastStep = { host: this.host, ratio: (this.stepRatio + actual) / 2 };
    }
    if (value >= MB && seconds >= 1) lastLink = { host: this.host, rate: value / seconds, at: this.lastByte };
  }

  drawing() {
    this.enter("drawing", this.kind === "step" ? t("Rendering 3D model") : t("Rendering drawing"));
  }

  snapshot() {
    const now = Date.now();
    const elapsed = Math.max(0, (now - this.started) / 1000);
    const age = Math.max(0, (now - this.since) / 1000);
    const { stage, bytes } = this;
    const result = (remaining: number | null, detail: string, label = this.label) => {
      if (remaining !== null) {
        const active = Math.max(0, elapsed - this.waited / 1000);
        const fraction = active / Math.max(0.01, active + remaining);
        this.percent = Math.max(this.percent, Math.min(99, Math.floor(100 * fraction)));
      }
      return { label, elapsed, percent: remaining === null ? null : this.percent, track: this.percent, remaining, detail };
    };
    const source = this.sourceBytes ? t("Source {0}", fileSize(this.sourceBytes)) : t("Source file");
    if (stage === "queued") return result(null, t("Starts after {0} finishes", (this.ahead || t("another file"))));
    if (stage === "opening") return result(age > 4 ? null : this.delivery + 1, t("Starting download soon"));
    if (stage === "drawing") return result(age < 2 ? 1 : null, t("Preparing first frame"));
    // A cache hit or brief LAN read should not flash a separate download estimate.
    if (stage === "source") {
      if (bytes?.total && bytes.received >= bytes.total) return result(null, t("{0} · Saving to PC", source), t("Checking source"));
      if (!bytes?.received || age < 1.5) return result(null, t("{0} · Checking on PC", source));
    }
    if (stage === "checking") return result(null, t("{0} · Ready on PC", source));
    if (bytes && bytes.total > 0) {
      const { received, total } = bytes;
      const detail = `${amount(received)} / ${amount(total)} MB`;
      const downloading = stage === "source";
      const prior = downloading ? 5 * MB : this.rate;
      // Measure only at byte acknowledgements; timer ticks must not lower throughput.
      const sampled = (this.lastByte - this.since) / 1000;
      const speed = received && sampled >= 0.5 ? received / sampled : prior;
      if (received === total) return result(now - this.lastByte > 2000 ? null : 1, t("Downloaded · Preparing view"));
      if (now - this.lastByte > 4000) return result(null, t("Slow connection · {0}", detail));
      // Wait for the first real sample before counting down a network transfer.
      const left = Math.max(0.5, (total - received) / speed - (received ? age - sampled : 0));
      return downloading
        ? result(left + this.conversion + this.delivery + 1, detail, this.fetching)
        : result(left + 1, detail);
    }
    // The first drawing of a day also waits for its converter to start, which no estimate knows of.
    if (age > Math.max(10, this.conversion * 1.15)) return result(null, t("Conversion is taking longer than expected"));
    return result(Math.max(1, this.conversion - age) + this.delivery + 1, source);
  }
}
