import { LockedDocument } from "../../../kit/viewer/locked";
import { ViewerProgress } from "../../../kit/design/progress";
import type { PluginTheme } from "../../../host/contract";
import { useRpc } from "../../../host/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { memo, startTransition, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Animated, Image, PixelRatio, Platform, Text, View } from "react-native";
import { inTurn, PAGE_GAP, pageAt, pageTop, pageWindow, resizeAnchor, textAt } from "./document-pages";
import type { PanelProps } from "../../../kit/viewer/registry";
import { useUnder } from "../../../kit/design/fold";
import { Grip } from "../../../kit/design/grip";
import { fileNameOf } from "../../../core/shared/file-types";
import { documentOpenRpc, documentPageRpc, LIGHT_EDGE_PX, PAGE_PENDING_MESSAGE } from "../shared";
import { blockColors, blockOf, line, Pill, type } from "../../../kit/design/look";
import { IconButton } from "../../../kit/design/ui";
import { useSettled } from "../../../kit/use-settled";
import { useViewportMotion } from "../../../kit/viewport";
import { friendlyError, isTransportError, withRetry } from "../../../kit/rpc-retry";
import { PATIENT } from "../../../kit/viewer/transfer";
import { OPEN_MS, placesLeft } from "../../../kit/left";
import { t } from "../../../core/shared/words";

const isWeb = Platform.OS === "web";
const ZOOM_MIN = 0.25;
const ZOOM_MAX = 6;
const ZOOM_RANGE = [ZOOM_MIN, ZOOM_MAX] as const;
/** What is left beside the text when it fills the screen, and the margins of most pages, for one that does not tell. */
const TEXT_EDGE = 12, MARGINS = { left: 0.1, right: 0.9 };

/** Where each document was left. Paseo takes the viewer away when another tab is shown. */
const spots = placesLeft<Omit<Focus, "fx" | "fy"> & { zoom: number }>(OPEN_MS);
const KIND_LABELS = { slides: t("Slides"), word: t("Word"), pdf: "PDF" } as const;

// A long document opens while its later pages are still being drawn on the PC. A page that is
// not ready yet is asked for again until it is.
const isPending = (error: unknown) => String(error).includes(PAGE_PENDING_MESSAGE());
const pageRetry = {
  retry: (failures: number, error: unknown) => failures < 40 && isPending(error),
  retryDelay: 1_500,
  // A page the connection lost, or one still being drawn, comes by itself. Any other error stays.
  refetchInterval: ({ state: { status, error } }: { state: { status: string; error: unknown } }) =>
    status === "error" && (isTransportError(error) || isPending(error)) ? 8_000 : false as const,
};

const turn = inTurn(2, 150);

/** What is not here yet is an empty sheet. Where that lasts, as while Office still draws it, it says so: it must not pass for a page with nothing on it. */
function Blank({ theme, label }: { theme: PluginTheme; label: string }) {
  const [late, setLate] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setLate(true), 1000); return () => clearTimeout(timer); }, []);
  return late && <Text style={{ color: "#767676", fontSize: type(theme).text }}>{label}</Text>;
}

const PageImage = memo(function PageImage({
  hostId,
  path,
  mtime,
  size: bytes,
  index,
  left,
  top,
  width,
  height,
  sharp,
  theme,
}: {
  hostId: string;
  path: string;
  mtime: number;
  size?: number;
  index: number;
  left: number;
  top: number;
  width: number;
  height: number;
  /** Shown larger than the light copy can sharply fill: fetch the full image too. */
  sharp: boolean;
  theme: PluginTheme;
}) {
  const fetchPage = useRpc(documentPageRpc);
  const image = (size: "light" | "full") => ({
    queryKey: ["document-page", hostId, path, mtime, bytes, index, size],
    queryFn: ({ signal }: { signal: AbortSignal }) => turn(signal, () => withRetry(() => fetchPage({ path, mtime, size: bytes, index, light: size === "light" }), { shouldContinue: () => !signal.aborted })),
    ...pageRetry,
    staleTime: Number.POSITIVE_INFINITY,
  });
  // The light copy loads first and stays on screen until the full image, if needed, arrives.
  const light = useQuery({ ...image("light"), gcTime: 30_000 }), full = useQuery({ ...image("full"), gcTime: 10_000, enabled: sharp });
  const page = sharp && full.data ? full : light;
  const uri = useMemo(() => (page.data ? `data:image/${page.data.data.startsWith("iVBOR") ? "png" : "jpeg"};base64,${page.data.data}` : null), [page.data]);
  // Paper, white under a dark theme too.
  return (
    <View pointerEvents="none" style={{ position: "absolute", left, top, width, height, borderRadius: blockOf(true).inner, overflow: "hidden", borderWidth: 1, borderColor: blockColors(theme.colors).fill,
      backgroundColor: "#FFFFFF", alignItems: "center", justifyContent: "center" }}>
      {uri ? (
        <Image source={{ uri }} style={{ width, height }} resizeMode="contain" fadeDuration={0} />
      ) : page.isError ? (
        <Text style={{ color: "#9d433b", fontSize: type(theme).text, padding: 12, textAlign: "center" }}>{t("{0}\nTap to retry", friendlyError(page.error))}</Text>
      ) : (
        <Blank theme={theme} label={t("Preparing page {0}", index + 1)} />
      )}
    </View>
  );
});

interface Focus {
  /** The point under the fingers, relative to the viewer. */
  fx: number;
  fy: number;
  /** Which page it was on, and where on that page, as fractions. */
  page: number;
  px: number;
  py: number;
}

export function DocumentPanel({ theme, layout, host, params, tab, toolsRef, onDown }: PanelProps) {
  const queryClient = useQueryClient();
  const openDocument = useRpc(documentOpenRpc);
  const [reload, setReload] = useState(0);
  const { setTitle } = tab;
  // Kept while the tab is open. It must not get into the query's key.
  const password = useRef<{ path: string; text: string }>(undefined);
  const typed = password.current?.path === params.path ? password.current.text : undefined;
  const query = (whole: boolean) => ({
    queryKey: ["document-open", host.id, params.path, reload, whole],
    // The PC shares one rendering between repeated opens, so asking again is cheap.
    queryFn: async () => {
      const { cover, ...opened } = await withRetry(() => openDocument({ path: params.path, password: typed, whole }), PATIENT);
      // The first page is here before anything asks for it, and takes the place of a quick picture from before.
      if (cover) queryClient.setQueryData(["document-page", host.id, params.path, opened.mtime, opened.size, 0, "light"], cover);
      return opened;
    },
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0, // Reopen against the latest host file version.
    // A long document, or one behind another in Office, takes longer than one request may.
    retry: (_: number, error: unknown) => isPending(error),
    retryDelay: 0,
  });
  const start = useQuery(query(false));
  // Word shows its first page before it knows of the others.
  const rest = useQuery({ ...query(true), enabled: !!start.data?.more });
  const doc = rest.data || rest.isError ? rest : start;
  useEffect(() => {
    setTitle(fileNameOf(params.path));
  }, [params.path, setTitle]);

  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const spot = host.id + "|" + params.path, [left] = useState(() => spots.of(spot));
  const [zoom, setZoom] = useState(left?.zoom ?? 1);
  const [current, setCurrent] = useState(0);
  const [visible, setVisible] = useState<[number, number]>([0, 0]);

  // Keep light previews immediate while a fling crosses pages on the phone.
  const settled = useSettled(layout.compact ? visible : null, 150);
  const pad = layout.compact ? blockOf(true).edge : PAGE_GAP;
  const fitWidth = Math.max(100, viewport.width - pad * 2);
  const pageWidth = Math.round(fitWidth * zoom);
  const pages = doc.data?.pages ?? [];
  const heights = useMemo(() => pages.map(([w, h]) => Math.round((pageWidth * h) / w)), [pages, pageWidth]);
  const offsets = useMemo(() => {
    const result: number[] = [];
    let y = pad;
    for (const height of heights) {
      result.push(y);
      y += height + PAGE_GAP;
    }
    result.push(y - PAGE_GAP + pad);
    return result;
  }, [heights, pad]);
  const contentW = Math.max(viewport.width, pageWidth + pad * 2);
  const contentH = Math.max(viewport.height, offsets[offsets.length - 1] ?? 0);
  const pageLeft = Math.round((contentW - pageWidth) / 2);

  const clampZoom = (value: number) => Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, value));

  // ---- Scrolling: a translate on native, the browser's own scrolling on the web

  const maxX = Math.max(0, contentW - viewport.width);
  const { room } = useUnder(), maxY = Math.max(0, contentH + room - viewport.height);
  useEffect(() => { onDown?.(0); }, []);
  const dimensions = { viewport, offsets, heights, pageLeft, pageWidth, zoom, slides: doc.data?.kind === "slides",
    pageKey: (index: number) => ["document-page", host.id, params.path, doc.data?.mtime, doc.data?.size, index] };
  const geometry = useRef(dimensions);
  geometry.current = dimensions;
  const visibleRef = useRef(visible);
  const currentRef = useRef(current);
  const pageTarget = useRef<number | null>(null);
  /** Where the document was left, until its page is here or the user has moved. */
  const returning = useRef(left);
  const showGrip = useRef<() => void>(null), gripY = useRef(-1);

  const updateVisible = (urgent = false) => {
    const g = geometry.current;
    if (!g.heights.length || !g.viewport.height) return;
    onDown?.(scroll.y);
    if (scroll.y > 0) returning.current = undefined;
    // Not for a zoom, which would put it over the text just made to fit.
    if (scroll.y !== gripY.current && (!urgent || gripY.current < 0)) showGrip.current?.();
    gripY.current = scroll.y;
    // Release a button selection on vertical scroll, allowing for browser rounding.
    const target = pageTarget.current;
    if (target !== null && (target >= g.heights.length || Math.abs(scroll.y - pageTop(g.offsets, target, g.viewport.height)) >= 1)) {
      pageTarget.current = null;
    }
    const { first, last, current: page } = pageWindow(g.offsets, scroll.y, g.viewport.height, pageTarget.current);
    if (page !== currentRef.current) {
      currentRef.current = page;
      startTransition(() => setCurrent(page));
    }
    const previous = visibleRef.current;
    if (previous[0] === first && previous[1] === last) return;
    const next: [number, number] = [first, last];
    visibleRef.current = next;
    if (urgent) setVisible(next);
    else startTransition(() => setVisible(next));
  };

  const {
    rootRef, scrollerRef, negativeX, negativeY,
    controls: { scroll, origin, fling, applyScroll, measure, y: down, zoomTo,
      resetPreview, previewTransform, touchHandlers, panResponder },
  } = useViewportMotion({
    viewport: doc.data && viewport.width ? viewport : null,
    maxX, maxY, zoom, zoomRange: ZOOM_RANGE, onScroll: updateVisible, onZoom: requestZoom,
    onWebTap(x, y, duration) { if (duration < 400) onTap(x, y); },
  });

  // ---- Zoom, previewed as a transform and applied once

  const pendingFocus = useRef<(Focus & { zoom?: number }) | null>(null);

  const focusAt = (fx: number, fy: number): Focus => {
    const g = geometry.current;
    const x = scroll.x + fx;
    const y = scroll.y + fy;
    const page = pageAt(g.offsets, y);
    const height = g.heights[page] || 1;
    return { fx, fy, page, px: (x - g.pageLeft) / Math.max(1, g.pageWidth), py: (y - (g.offsets[page] ?? 0)) / height };
  };

  function requestZoom(next: number, fx: number, fy: number, target: number | null = null) {
    const value = clampZoom(next);
    if (Math.abs(value - geometry.current.zoom) < 0.01) {
      // Opposite toolbar presses can cancel before React commits the first one.
      if (pendingFocus.current?.zoom !== undefined) {
        pendingFocus.current = null;
        setZoom(value);
      }
      resetPreview(true);
      return;
    }
    const focus = focusAt(fx, fy);
    pageTarget.current = target;
    pendingFocus.current = { ...focus, zoom: value };
    setZoom(value);
  }

  // Restore the same point on the page after a zoom or resize.
  // biome-ignore lint/correctness/useExhaustiveDependencies: run when the page layout changes
  useLayoutEffect(() => {
    const back = returning.current, focus = pendingFocus.current ?? (back && viewport.width && back.page < heights.length ? { ...back, fx: 0, fy: 0 } : null);
    if (focus) {
      returning.current = undefined;
      pendingFocus.current = null;
      const x = pageLeft + focus.px * pageWidth - focus.fx;
      const target = pageTarget.current;
      const y = target !== null && target < heights.length
        ? pageTop(offsets, target, viewport.height)
        : (offsets[focus.page] ?? 0) + focus.py * (heights[focus.page] ?? 0) - focus.fy;
      applyScroll(x, y);
      resetPreview();
      // Until its page is here it waits at the top: farther down it would be somewhere the user went.
    } else applyScroll(scroll.x, back ? 0 : scroll.y);
  }, [offsets, pageLeft, viewport]);
  /** Where the document is now, for those who come back to it. */
  const here = () => {
    const { zoom } = geometry.current, { page, px, py } = focusAt(0, 0);
    return returning.current ?? (scroll.y > 0 || zoom !== 1 ? { page, px, py, zoom } : undefined);
  };
  useEffect(() => () => { if (returning.current || geometry.current.heights.length) spots.keep(spot, here()); }, [spot]);

  const lastTap = useRef(0);
  const onTap = (pageX: number, pageY: number) => {
    const g = geometry.current, x = pageX - origin.x, y = pageY - origin.y, { page, px, py } = focusAt(x, y), now = Date.now();
    if (now - lastTap.current >= 320) {
      lastTap.current = now;
      void queryClient.refetchQueries({ queryKey: g.pageKey(page), type: "active", predicate: ({ state }) => state.status === "error" });
      return;
    }
    lastTap.current = 0;
    let next = 1, left = 0, to = Math.max(0, (g.viewport.width - g.pageWidth / g.zoom) / 2);
    if (Math.abs(g.zoom - 1) < 0.05) {
      const text = textAt(queryClient.getQueryData<{ ink?: string }>([...g.pageKey(page), "light"])?.ink, px, py) ?? MARGINS;
      next = Math.min(4, (g.viewport.width - 2 * TEXT_EDGE) / (g.pageWidth / g.zoom * (text.right - text.left)));
      // A slide or a drawing fills its page already, so it just gets larger.
      if (next < (g.slides ? 1.5 : 1.15)) return zoomTo(2.5, x, y);
      left = text.left; to = TEXT_EDGE;
    }
    // Around the point that brings the text's left edge to its place, and the top of the document no lower than the screen's.
    const ratio = next / g.zoom, edge = g.pageLeft + left * g.pageWidth - scroll.x;
    zoomTo(next, (ratio * edge - to) / (ratio - 1), ratio < 1 ? Math.min(y, ratio * scroll.y / (1 - ratio)) : y);
  };

  // ---- Gestures. Native: one finger pans freely with momentum, two fingers zoom, a double tap
  // fits the text or the page. Web: the browser scrolls; pinches and double taps are observed.

  const [pan] = useState(() => panResponder?.({ onTap: (state) => onTap(state.x0, state.y0) }));

  const stepPage = (delta: number) => {
    const target = Math.max(0, Math.min(pages.length - 1, currentRef.current + delta));
    fling.stop();
    pageTarget.current = target;
    applyScroll(scroll.x, pageTop(offsets, target, viewport.height));
  };
  const zoomBy = (delta: number) => {
    const next = delta === 0 ? 1 : Math.round(((pendingFocus.current?.zoom ?? geometry.current.zoom) + delta) * 20) / 20;
    fling.stop();
    // Toolbar zoom follows the selected page or reading position. Gestures use their own focal point.
    const anchor = resizeAnchor(scroll.y, maxY, pad, viewport.height, viewport.height);
    requestZoom(next, viewport.width / 2, anchor.from, pageTarget.current);
  };

  const again = () => { returning.current = here(); setReload((value) => value + 1); };
  // What a computer has in a row above the page, also in a narrow window, a phone finds in its menu. The rest it does with fingers.
  useImperativeHandle(toolsRef, () => doc.data ? [
    { icon: "Maximize", label: t("Fit to screen"), run: () => zoomBy(0) }, { icon: "RotateCw", label: t("Refresh"), run: again },
  ] : []);

  if (doc.isError) {
    return <View style={{ flex: 1, backgroundColor: blockColors(theme.colors).ground }}><LockedDocument key={reload} theme={theme} compact={layout.compact} host={host} path={params.path} error={doc.error} tried={typed !== undefined}
      onPassword={(text) => { password.current = { path: params.path, text }; again(); }} onRetry={again} /></View>;
  }
  const { compact } = layout, colors = theme.colors, size = type(theme, compact), muted = { fontSize: size.small, color: colors.foregroundMuted }, place = `${current + 1} / ${doc.data?.more ? "…" : pages.length}`;
  const button = (icon: string, label: string, onPress: () => void, disabled = false) =>
    <IconButton {...{ theme, compact, icon, label, onPress, disabled }} />;

  // Physical pixels a page fills on screen, against the width of its light copy.
  const pixelRatio = PixelRatio.get();
  const sharpAt = (index: number) => {
    if (index < visible[0] || index > visible[1]) return false;
    if (layout.compact && settled && (index < settled[0] || index > settled[1])) return false;
    const [w, h] = pages[index];
    const edge = Math.max(w, h);
    return edge > LIGHT_EDGE_PX && pageWidth * pixelRatio > w * LIGHT_EDGE_PX / edge * 1.1;
  };
  const pageViews: React.ReactNode[] = [];
  if (doc.data) {
    // Preload only a light copy of the neighboring pages.
    const end = Math.min(visible[1] + 1, pages.length - 1);
    for (let index = Math.max(0, visible[0] - 1); index <= end; index++) {
      pageViews.push(
        <PageImage
          key={index}
          hostId={host.id}
          path={params.path}
          mtime={doc.data.mtime}
          size={doc.data.size}
          index={index}
          left={pageLeft}
          top={offsets[index]}
          width={pageWidth}
          height={heights[index]}
          sharp={sharpAt(index)}
          theme={theme}
        />,
      );
    }
  }

  return (
    <View style={{ flex: 1, backgroundColor: blockColors(colors).ground }}>
      {compact && !isWeb ? null : <View style={compact ? line : { ...line, gap: 2, paddingHorizontal: blockOf(false).edge, paddingVertical: 3 }}>
        {/* A narrow window has no room for it, and the name of the file says it too. */}
        {!compact && <Text style={{ ...muted, paddingHorizontal: 6 }}>{doc.data ? KIND_LABELS[doc.data.kind] : t("Document")}</Text>}
        {button("ArrowUp", t("Previous page"), () => stepPage(-1), !doc.data || current === 0)}
        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: size.text, fontWeight: "600", fontVariant: ["tabular-nums"], color: colors.foreground, minWidth: compact ? 0 : 56, textAlign: "center" }}>{doc.data ? place : "-"}</Text>
        {button("ArrowDown", t("Next page"), () => stepPage(1), !doc.data || current >= pages.length - 1)}
        <View style={{ flex: 1 }} />
        {button("ZoomOut", t("Zoom out"), () => zoomBy(-0.25))}
        <View style={{ minWidth: 52, alignItems: "center", flexShrink: 0 }}><Pill {...{ theme, compact }} label={Math.round(zoom * 100) + "%"} name={t("Fit to screen")} onPress={() => zoomBy(0)} /></View>
        {button("ZoomIn", t("Zoom in"), () => zoomBy(0.25))}
        {button("RotateCw", t("Refresh"), again)}
      </View>}
      {doc.data?.truncated ? (
        <Text style={{ ...muted, paddingHorizontal: 12, paddingVertical: 6 }}>{t("Showing only the first {0} {0|page|pages}.", pages.length)}</Text>
      ) : null}
      <View style={{ flex: 1 }} {...pan?.panHandlers}>
        <View
          ref={rootRef}
          style={{ flex: 1, overflow: "hidden" }}
          onLayout={(event) => {
            const { width, height } = event.nativeEvent.layout;
            measure();
            if (width <= 0 || height <= 0 || (width === viewport.width && height === viewport.height)) return;
            if (viewport.width && pages.length && !pendingFocus.current) {
              fling.stop();
              const anchor = resizeAnchor(scroll.y, maxY, pad, viewport.height, height);
              const focus = focusAt(viewport.width / 2, anchor.from);
              pendingFocus.current = { ...focus, fx: width / 2, fy: anchor.to };
            }
            setViewport({ width, height });
          }}
          {...touchHandlers}
        >
          {!doc.data ? (
            <ViewerProgress key={params.path} centered theme={theme} seconds={/\.pdf$/i.test(params.path) ? 2 : /\.(pp|pot|odp)/i.test(params.path) ? 3 : 7}
              label={/\.pdf$/i.test(params.path) ? t("Preparing first PDF page") : t("Converting document preview")} />
          ) : viewport.width === 0 ? null : (
            <Animated.View
              style={{
                position: "absolute",
                left: 0,
                top: 0,
                width: viewport.width,
                height: viewport.height,
                transform: previewTransform,
              }}
            >
              {isWeb ? (
                <View ref={scrollerRef} style={{ position: "absolute", left: 0, top: 0, width: viewport.width, height: viewport.height }}>
                  <View style={{ width: contentW, height: contentH }}>{pageViews}</View>
                </View>
              ) : (
                <Animated.View style={{ width: contentW, height: contentH, transform: [{ translateX: negativeX }, { translateY: negativeY }] }}>{pageViews}</Animated.View>
              )}
            </Animated.View>
          )}
        </View>
        {doc.data && compact && !isWeb && pages.length > 1 && maxY > 0 ? <Grip theme={theme} y={down} maxY={maxY} height={viewport.height - room} label={place} showRef={showGrip}
          onStart={() => { fling.stop(); return scroll.y; }} onMove={(top) => applyScroll(scroll.x, top, "pan")} onStep={stepPage} /> : null}
      </View>
    </View>
  );
}
