import { blockColors, blockOf, ink, type } from "../design/look";
import { ErrorView } from "../design/ui";
import { isDark, raised } from "../design/tokens";
import { CadTimeline } from "./timeline";
import { TimelineProgress } from "../design/progress";
import type { PluginTheme } from "../../host/contract";
import { useRpc } from "../../host/client";
import { copyText, HtmlFrame, type HtmlFrameHandle, useToast } from "../../host/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ComponentType, type ReactNode, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Platform, View } from "react-native";
import type { PanelProps } from "./registry";
import { fileNameOf } from "../../core/shared/file-types";
import { type ViewerKind, viewerCancelRpc, viewerChunkRpc, viewerPrepareRpc } from "../../core/shared/viewers";
import { feel } from "../design/press";
import { friendlyError, withRetry } from "../rpc-retry";
import { PATIENT, transferChunks } from "./transfer";
import { speaking } from "../speaking";
import { says, t } from "../../core/shared/words";

/**
 * The frame announces ready, then accepts init → ordered chunks → done.
 * It acknowledges decoded bytes and the first draw, or reports a failure.
 * A run id keeps late responses from a replaced frame out of the current one.
 */

/** What the pages in the `frames` folders look like. They put it on with kit/frames/theme.js; the text sizes are among it. */
export function frameTheme(theme: PluginTheme, compact = true) {
  const { surface0, foreground, foregroundMuted, border, accent } = theme.colors, dark = isDark(surface0), { rest } = blockColors(theme.colors), { outer } = blockOf(compact);
  // `soft` lies under what is on. A dark accent needs more weight to show on a dark surface.
  return { dark, background: surface0, surface: raised(theme.colors), raised: rest, foreground, muted: foregroundMuted, border, accent, ink: ink(theme.colors), warning: theme.colors.statusWarning,
    soft: accent + (dark ? "57" : "24"), outer, ...type(theme, compact) };
}

const LABELS: Record<ViewerKind, string> = { step: t("3D model"), dwg: t("Drawing") };

/** A workspace panel that shows one kind of converted file in the page `html`. */
export function createViewerPanel(kind: ViewerKind, page: string): ComponentType<PanelProps & { preview?: ReactNode; timeline?: CadTimeline; onBom?(name: string): void; onCancel?(): void }> {
  const html = speaking(page);
  return function ViewerPanel({ theme, layout, host, params, tab, backRef, toolsRef, preview, timeline: source, onBom, onCancel }) {
    const colors = theme.colors;
    const toast = useToast();
    const prepare = useRpc(viewerPrepareRpc);
    const fetchChunk = useRpc(viewerChunkRpc);
    const stopConversion = useRpc(viewerCancelRpc);
    const queryClient = useQueryClient();
    const [reload, setReload] = useState(0);
    const [cancelled, setCancelled] = useState(false);
    const timeline = useMemo(() => (!reload && source) || new CadTimeline(host.id, kind),
      [source, host.id, params.path, reload]);
    const { setTitle } = tab;
    useEffect(() => {
      if (params.path) setTitle(fileNameOf(params.path));
    }, [params.path, setTitle]);

    const fileKey = ["viewer-open", host.id, kind, params.path, reload];
    const file = useQuery({
      enabled: Boolean(params.path) && !cancelled,
      queryKey: fileKey,
      queryFn: async ({ signal }) => {
        const input = { path: params.path, kind };
        const options = { ...PATIENT, timeoutMs: 12_000, shouldContinue: () => !signal.aborted };
        timeline.checking();
        const started = Date.now();
        let retry = reload > 0;
        while (!signal.aborted) {
          const status = await withRetry(() => prepare({ ...input, retry }), options).catch(error => {
            // Another device stopped it. Here somebody still waits for it.
            if (!says(String(error), "Task canceled.")) throw error;
          });
          if (signal.aborted) break;
          retry = false;
          if (!status) continue;
          timeline.prepare(status);
          if (status.file) return status.file;
          if (Date.now() - started > 330_000) {
            throw new Error(t("Conversion is taking a while. It continues on your PC, so try again to resume."));
          }
        }
        throw new Error(t("View request canceled."));
      },
      staleTime: Number.POSITIVE_INFINITY,
      gcTime: 0,
      retry: false,
    });

    const frame = useRef<HtmlFrameHandle>(null);
    const colorsForFrame = useMemo(() => frameTheme(theme, layout.compact), [theme, layout.compact]);
    const themeRef = useRef(colorsForFrame);
    themeRef.current = colorsForFrame;
    // The page loads while the PC still converts. Each time it says it is ready (it may reload), the data
    // is sent again from the start; a newer run stops an older one.
    const run = useRef(0);
    /** `open`: how much lies over the picture in the page. */
    const page = useRef<{ gzip: boolean; open: number } | null>(null);
    const [frameError, setFrameError] = useState<string | null>(null);
    const data = file.data;
    const [displayed, setDisplayed] = useState(false);
    const watchdog = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const fail = useCallback((message: string) => {
      clearTimeout(watchdog.current);
      run.current++;
      setFrameError(message);
    }, []);

    const send = useCallback(
      async (opened: NonNullable<typeof data>, supportsGzip: boolean) => {
        const packed = supportsGzip ? opened.packed : undefined;
        const transfer = packed ?? opened;
        clearTimeout(watchdog.current);
        setDisplayed(false);
        timeline.transfer(transfer.bytes);
        const current = ++run.current;
        const alive = () => current === run.current;
        try {
          frame.current?.postMessage({
            type: "init", run: current,
            bom: !!onBom,
            compact: layout.compact,
            theme: themeRef.current,
            meta: opened.meta,
            bytes: transfer.bytes,
            chunks: transfer.chunks,
            unpacked: packed ? opened.bytes : 0,
          });
          await transferChunks({
            hostId: host.id,
            source: { path: params.path, kind, mtime: opened.mtime, revision: opened.revision, gzip: !!packed },
            transfer,
            refresh: reload > 0,
            active: alive,
            fetchChunk,
            onChunk: (index, chunk) => frame.current?.postMessage({ type: "chunk", run: current, index, data: chunk }),
          });
          if (alive()) {
            watchdog.current = setTimeout(() => fail(t("First frame is delayed. Try again.")), 60_000);
            frame.current?.postMessage({ type: "done", run: current });
          }
        } catch (error) {
          if (alive()) fail(friendlyError(error));
        }
      },
      // biome-ignore lint/correctness/useExhaustiveDependencies: fetchChunk is stable per host
      [params.path, layout.compact, host.id, reload, timeline, fail, onBom],
    );

    useLayoutEffect(() => {
      setDisplayed(false);
      if (data) {
        timeline.opening(data.packed?.bytes ?? data.bytes);
        if (page.current) void send(data, page.current.gzip);
        else watchdog.current = setTimeout(() => fail(t("Couldn't open the view. Try again.")), 30_000);
      }
      return () => {
        clearTimeout(watchdog.current);
        run.current++;
      };
      // Not when only `send` is another one, as after the phone was turned.
      // biome-ignore lint/correctness/useExhaustiveDependencies: see above
    }, [data, fail, timeline]);

    useEffect(() => {
      frame.current?.postMessage({ type: "theme", theme: colorsForFrame });
    }, [colorsForFrame]);

    const onMessage = (message: unknown) => {
      if (!message || typeof message !== "object") return;
      const { type, text, message: body, variant, run: id, received, open } = message as Record<string, unknown>;
      if (type === "feel") feel("tick");
      else if (type === "ready") {
        page.current = { gzip: (message as { gzip?: boolean }).gzip === true, open: 0 };
        if (data) void send(data, page.current.gzip);
      }
      else if (type === "layer" && page.current) page.current.open = Number(open);
      else if (type === "bom" && kind === "step" && typeof text === "string") onBom?.(text.slice(0, 512));
      else if (id === run.current) {
        if (type === "progress" && typeof received === "number") timeline.received(received);
        if (type === "drawing") timeline.drawing();
        if (type === "displayed") {
          clearTimeout(watchdog.current);
          setDisplayed(true);
        }
        if (type === "failed") fail(typeof body === "string" ? body : t("Couldn't display the drawing."));
      } else if (type === "toast" && typeof body === "string") {
        if (variant === "error") toast.error(body);
        else toast.show(body, variant === "success" ? { variant: "success" } : undefined);
      } else if (type === "copy" && typeof text === "string") {
        void copyText(text).then(
          () => toast.show(t("Copied"), { variant: "success" }),
          () => toast.error(t("Couldn't copy")),
        );
      }
    };

    // Before there is a path, the screen that is still fetching the original stops it.
    const cancel = () => {
      if (!params.path) return onCancel?.();
      setCancelled(true);
      run.current++;
      clearTimeout(watchdog.current);
      if (data) return;
      void queryClient.cancelQueries({ queryKey: fileKey });
      void stopConversion({ path: params.path, kind }).catch(error => toast.error(friendlyError(error)));
    };

    const again = () => {
      setFrameError(null);
      setCancelled(false);
      page.current = null;
      setReload((value) => value + 1);
    };
    useImperativeHandle(toolsRef, () => displayed ? [{ icon: "RotateCw", label: t("Refresh"), run: again }] : []);
    // On a computer Escape closes these, and the arrow leaves.
    useImperativeHandle(backRef, () => () => {
      if (Platform.OS !== "android" || !frame.current || !page.current?.open) return false;
      // Not left to the page's answer: one that hangs would hold the user in the file.
      page.current.open--;
      frame.current.postMessage({ type: "back" });
      return true;
    });

    if (!HtmlFrame) return <ErrorView theme={theme} icon="FileX" message={t("This version of Paseo doesn't support the {0} viewer. Update the app.", LABELS[kind])} />;
    if (cancelled || file.isError || frameError) {
      return (
        <ErrorView theme={theme} icon={cancelled ? "CircleX" : "FileX"}
          message={cancelled ? t("Canceled.") : frameError ?? friendlyError(file.error)} onRetry={again}>
          {preview}
        </ErrorView>
      );
    }
    return (
      <View style={{ flex: 1, backgroundColor: colors.surface0 }}>
        <HtmlFrame
          // Refresh starts the page afresh.
          key={reload}
          ref={frame}
          html={html}
          fill
          scrollEnabled={false}
          onMessage={onMessage}
          onError={(event) => {
            // A script error leaves a dead page; anything else is the page's own business.
            if (event.type === "script" || event.type === "load") fail(t("Couldn't start the viewer: {0}", event.message));
          }}
        />
        {!displayed && (
          <View style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0 }}>
            <TimelineProgress key={reload} theme={theme} timeline={timeline} preview={preview}
              onCancel={params.path || onCancel ? cancel : undefined} />
          </View>
        )}
      </View>
    );
  };
}

