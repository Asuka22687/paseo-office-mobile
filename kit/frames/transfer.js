// The host owns progress UI. Both renderers acknowledge bytes after decoding,
// and completion only after drawing the first frame for this run.
// `layers` is what can lie over the picture, as [element, close], the uppermost first. The host's way back closes them.
function connectViewer({ init, theme, show, layers = [] }) {
  const post = message => window.parent.postMessage(message, "*");
  const open = () => layers.filter(([element]) => !element.hidden && !element.classList.contains("hide"));
  let active, told = 0;
  const seen = new window.MutationObserver(() => {
    const { length } = open();
    if (length !== told) post({ type: "layer", open: told = length });
  });
  for (const [element] of layers) seen.observe(element, { attributeFilter: ["class", "hidden"] });
  window.addEventListener("message", async event => {
    if (event.source !== window.parent) return;
    let m = event.data;
    if (typeof m === "string") {
      try { m = JSON.parse(m); } catch { return; }
    }
    if (!m || typeof m !== "object") return;
    if (m.type === "theme") return theme(m.theme);
    if (m.type === "back") return open()[0]?.[1]();
    if (m.type === "init") active = { run: m.run, chunk: 0, received: 0, last: -Infinity };
    const job = active;
    if (!job || job.run !== m.run) return;
    const report = (type, extra) => post({ type, run: job.run, ...extra });
    try {
      if (m.type === "init") {
        theme(m.theme);
        init(m);
        job.chunks = m.chunks;
        job.unpacked = m.unpacked;
        job.meta = m.meta;
        job.bytes = new Uint8Array(m.bytes);
      } else if (m.type === "chunk" && job.bytes) {
        if (m.index !== job.chunk++ || m.index >= job.chunks) throw Error(tr("File download was incomplete. Try again."));
        job.received += decodeViewerChunk(job.bytes, job.received, m.data);
        const now = performance.now();
        if (now - job.last >= 200 || job.chunk === job.chunks) {
          job.last = now;
          report("progress", { received: job.received });
        }
      } else if (m.type === "done" && job.bytes) {
        let data = job.bytes;
        job.bytes = null;
        if (job.chunk !== job.chunks || job.received !== data.length) throw Error(tr("Drawing didn't finish downloading."));
        if (job.unpacked) {
          try { data = await inflateViewer(data, job.unpacked, job.meta.runs, () => active === job); }
          catch { throw Error(tr("Couldn't decompress the drawing.")); }
          if (!data || active !== job) return;
        }
        const { details } = job.meta;
        if (details) Object.assign(job.meta, JSON.parse(new TextDecoder().decode(data.subarray(details[0], details[0] + details[1]))));
        report("drawing");
        const displayed = () => {
          if (active !== job) return;
          active = null;
          report("displayed");
        };
        show(data, displayed);
        // Behind another app there is no frame to wait for. The host would take that for a failure; the picture comes with the user.
        if (window.document?.hidden) displayed();
      }
    } catch (error) {
      if (active !== job) return;
      active = null;
      report("failed", { message: error instanceof RangeError ? tr("Not enough memory to open the drawing.") : error.message });
    }
  });
  post({ type: "ready", gzip: supportsViewerGzip() });
}

// Shared fallback for older Android webviews without the typed-array base64 API.
function decodeViewerChunk(buffer, offset, encoded) {
  const target = buffer.subarray(offset);
  if (typeof target.setFromBase64 === "function") {
    const result = target.setFromBase64(encoded);
    if (result.read !== encoded.length) throw Error(tr("File download was incomplete. Try again."));
    return result.written;
  }
  const binary = atob(encoded);
  if (binary.length > target.length) throw Error(tr("File download was incomplete. Try again."));
  for (let i = 0; i < binary.length; i++) target[i] = binary.charCodeAt(i);
  return binary.length;
}

function supportsViewerGzip() {
  return typeof DecompressionStream === "function" && typeof ReadableStream === "function";
}

// Unpacks straight into the result, undoing `regroup` in features/cad/workers/binary.cjs: `runs` lists the
// [bytes, bytes per record] whose bytes were put together by their place in the record.
async function inflateViewer(data, size, runs, current) {
  if (!current()) return null;
  // Feed views of the compressed bytes to the decoder without a second whole-file Blob.
  let offset = 0;
  const source = new ReadableStream({
    pull(controller) {
      if (offset >= data.length) return controller.close();
      controller.enqueue(data.subarray(offset, offset += 256 * 1024));
    },
  });
  const reader = source.pipeThrough(new DecompressionStream("gzip")).getReader();
  const output = new Uint8Array(size);
  let received = 0, next = 0;
  // The run being filled, which byte of its records, where the next one goes and its predecessor.
  let start = 0, end = 0, stride = 1, plane = 0, at = 0, last = 0;
  function nextPlane() {
    if (++plane >= stride || start + plane >= end) {
      const run = runs[next++];
      start = end;
      end += run[0];
      stride = run[1];
      plane = 0;
    }
    at = start + plane;
    last = 0;
  }
  for (;;) {
    const { done, value } = await reader.read();
    if (!current()) { await reader.cancel(); return null; }
    if (done) break;
    received += value.length;
    if (received > size) { await reader.cancel(); break; }
    for (let i = 0; i < value.length;) {
      if (at >= end) nextPlane();
      const stop = Math.min(value.length, i + Math.ceil((end - at) / stride));
      if (stride > 1) {
        // Plain local variables: this loop runs once for every byte.
        const step = stride;
        let to = at, sum = last;
        for (; i < stop; i++, to += step) output[to] = sum = (sum + value[i]) & 255;
        at = to;
        last = sum;
      } else {
        output.set(value.subarray(i, stop), at);
        at += stop - i;
        i = stop;
      }
    }
  }
  if (received !== size) throw Error(tr("File download was incomplete. Try again."));
  return output;
}
