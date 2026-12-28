(() => {
  const Source = window.MediaSource || window.ManagedMediaSource;
  const post = value => window.parent.postMessage(value, "*");
  const status = document.getElementById("status");
  let player, source, buffer, url, info, generation, start = 0;
  let pending = false, done = false, parts = [], received = 0;
  let opening = true, resetting = false, fresh = false, back = 1, seekTimer;
  // `limit` is the best quality this connection or web view has managed; `resume` where a new player goes on.
  const picker = document.getElementById("quality"), LOWER = { source: "high", high: "saver" };
  let limit, resume = null, held = null, stalls = 0, stallTimer, showTimer;

  function fail() {
    post({ type: "error", generation });
  }

  function open(mode, offset = 0, picked) {
    opening = true;
    start = offset;
    status.textContent = tr("Opening media…");
    post({ type: "open", mode, start, picked, quality: picked ? undefined : limit });
  }

  /** A player cannot change formats midway everywhere, so another quality gets a new one. */
  function reopen(picked) {
    // Without a source the last one is still opening. Where to go on is known, and the PC drops what it was asked before.
    if (!source) return open("stream", start, picked);
    resume = { at: player.currentTime, play: !player.paused };
    stalls = 0;
    clearTimeout(stallTimer);
    clearTimeout(seekTimer);
    seekTimer = undefined;
    player.onerror = player.onwaiting = player.onseeking = player.ontimeupdate = player.onplay = player.oncanplay = null;
    player.pause();
    if (buffer) buffer.onupdateend = buffer.onerror = null;
    source = buffer = held = null;
    resetting = false;
    open("stream", Math.max(0, resume.at - 0.5), picked);
  }

  /** Goes one quality down; false when there is none. */
  function lower() {
    if (!info?.duration || !info.video || !LOWER[info.quality]) return false;
    limit = LOWER[info.quality];
    reopen();
    return true;
  }

  function ahead() {
    const { currentTime, buffered } = player;
    // Of a file whose picture begins after its sound, a player shows by itself what comes within the first second.
    const from = Math.max(currentTime + 0.08, start ? 0 : 0.95);
    for (let i = 0; i < buffered.length; i++) {
      if (buffered.start(i) <= from && buffered.end(i) > currentTime) {
        return buffered.end(i) - currentTime;
      }
    }
    return 0;
  }

  function pump() {
    if (opening || resetting || seekTimer || pending || (done && !held)) return;
    if (source) {
      if (!buffer || buffer.updating || source.readyState !== "open") return;
      const ranges = buffer.buffered;
      // Keep only a short rewind window, even for a multi-hour recording.
      if (ranges.length && player.currentTime - ranges.start(0) > 35) {
        buffer.remove(0, player.currentTime - 20);
        return;
      }
      if (held) return append();
      // Web views refuse more than some tens of megabytes ahead. Only the file's own picture can be that heavy.
      const most = info.quality === "source" ? 18e6 / (info.bytes / info.duration) : Infinity;
      if (ahead() >= Math.min(player.paused ? 1 : 12, most)) return;
    }
    pending = true;
    post({ type: "read", generation });
  }

  function append() {
    const bytes = held;
    held = null;
    try { buffer.appendBuffer(bytes); } catch (error) {
      if (error.name !== "QuotaExceededError") throw error;
      // Full: goes in once playing has moved on.
      held = bytes;
    }
  }

  function restart() {
    // Keep the same element, gesture and controls during remote seeks.
    open("stream", Math.max(0, Math.min(info.duration - 0.1, player.currentTime) - 0.5));
    resetting = true;
    held = null;
    if (source.readyState === "open") buffer.abort();
    buffer.remove(0, source.duration);
  }

  function updated() {
    if (buffer.updating) return;
    if (resetting) {
      resetting = false;
      if (opening) return;
    }
    // Where nothing is at the place that was asked for, there is nothing in the file, and a player waits for it for ever.
    if (fresh && !seekTimer && buffer.buffered.length) {
      fresh = false;
      if (!ahead() && player.currentTime < buffer.buffered.start(0)) player.currentTime = buffer.buffered.start(0);
    }
    if (done && !held) {
      if (!buffer.buffered.length) {
        if (!start) return fail();
        // The picture ended before, and only the sound goes on.
        player.currentTime = Math.max(0, start - (back *= 2));
        return;
      }
      back = 1;
      if (source.readyState === "open") source.endOfStream();
    } else pump();
  }

  function mount() {
    if (url) URL.revokeObjectURL(url);
    document.body.className = info.video ? "video" : "";
    document.querySelector("nav").hidden = info.video;
    player = document.createElement(info.video ? "video" : "audio");
    player.controls = true;
    player.playsInline = true;
    player.preload = "auto";
    player.setAttribute("aria-label", info.name);
    document.getElementById("player").replaceChildren(player);
    player.oncanplay = () => { status.textContent = ""; clearTimeout(stallTimer); };
    player.onwaiting = () => {
      status.textContent = tr("Buffering…");
      clearTimeout(stallTimer);
      // Only a quality nobody asked for gives way to a slow connection.
      if (picker.value === "auto" && !player.seeking && player.currentTime > 0) {
        if (++stalls > 2 && lower()) return;
        stallTimer = setTimeout(lower, 5000);
      }
      pump();
    };
    player.onplaying = player.onpause = () => document.body.classList.toggle("playing", !player.paused);
    player.onplay = player.ontimeupdate = pump;
    player.onseeking = function seek() {
      // Phone scrubbers can emit many seeks during a single drag.
      clearTimeout(seekTimer);
      if (resume && Math.abs(player.currentTime - resume.at) < 0.01) return;
      resume = null;
      seekTimer = setTimeout(() => {
        seekTimer = undefined;
        // At the end of all there is, nothing is ahead and nothing is missing. Elsewhere waiting for it would load everything up to there.
        const { currentTime, buffered } = player, over = done && buffered.length && currentTime >= buffered.end(buffered.length - 1);
        if (buffer && !ahead() && !over) {
          if (resetting) seek();
          else restart();
        } else pump();
      }, 140);
    };
    player.onerror = () => {
      if (!info.duration && Source) open("stream");
      else if (info.quality !== "source" || !lower()) fail();
    };
    // Of a picture in a kind that a web view does not know it only plays the sound, over a black screen, and that is no error to it. The PC
    // converts it. Until it does, and where it cannot, this goes on: the file may have no picture at all.
    player.onloadedmetadata = () => { if (info.video && !info.duration && !player.videoWidth && Source) post({ type: "open", mode: "stream", start: 0, spare: true }); };
    if (!info.duration) return pump();

    if (!Source.isTypeSupported(info.mime)) return info.quality === "source" && lower() ? undefined : fail();
    const opened = source = new Source();
    source.addEventListener("sourceopen", () => {
      // Another quality may have taken its place meanwhile.
      if (source !== opened) return;
      source.duration = info.duration;
      buffer = source.addSourceBuffer(info.mime);
      buffer.onupdateend = updated;
      buffer.onerror = () => player.onerror?.();
      if (resume) {
        player.currentTime = resume.at;
        if (resume.play) void player.play().catch(() => {});
      }
      pump();
    }, { once: true });
    player.disableRemotePlayback = true;
    player.src = url = URL.createObjectURL(source);
  }

  function chunk(msg) {
    pending = false;
    if (msg.expired) {
      if (buffer) restart();
      else open("original");
      return;
    }
    done = msg.done;
    const raw = atob(msg.data);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    if (buffer) {
      if (bytes.length) { held = bytes; append(); }
      else updated();
      return;
    }
    parts.push(bytes);
    received += bytes.length;
    if (!done) {
      status.textContent = tr("Loading {0}%", Math.floor(received * 100 / info.bytes));
      pump();
      return;
    }
    player.src = url = URL.createObjectURL(new Blob(parts, { type: info.mime }));
    parts = [];
  }

  function pause() {
    if (resume) resume.play = false;
    player?.pause();
  }
  window.addEventListener("message", ({ data: msg }) => {
    if (msg?.type === "pause") pause();
    if (msg?.theme) wearTheme(msg.theme);
    if (msg?.type === "init") {
      info = msg;
      picker.value = limit ? "auto" : msg.preferred;
      picker.options[0].text = tr("Auto ({0})", picker.querySelector(`[value=${msg.quality}]`).text);
      picker.hidden = !msg.video || !msg.duration;
      generation = msg.generation;
      opening = pending = done = false;
      fresh = true;
      received = 0;
      parts = [];
      if (!buffer) mount();
      else if (!resetting) pump();
    } else if (msg?.type === "chunk" && !opening && msg.generation === generation) {
      chunk(msg);
    }
  });
  function skip(seconds) {
    if (Number.isFinite(player.duration)) player.currentTime = Math.max(0, Math.min(player.duration, player.currentTime + seconds));
  }
  document.getElementById("back").onclick = () => skip(-10);
  document.getElementById("forward").onclick = () => skip(10);
  picker.onchange = () => { limit = undefined; reopen(picker.value); };
  // Out of the way while playing, like the player's own controls.
  document.addEventListener("pointerdown", () => {
    document.body.classList.add("touched");
    clearTimeout(showTimer);
    showTimer = setTimeout(() => document.body.classList.remove("touched"), 3500);
  }, true);
  document.addEventListener("visibilitychange", () => { if (document.hidden) pause(); });
  window.addEventListener("pagehide", () => { if (url) URL.revokeObjectURL(url); });
  open(Source ? "auto" : "original");
})();
