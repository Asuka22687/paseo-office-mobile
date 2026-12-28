import { useQuery } from "@tanstack/react-query";
import { memo, type ReactNode } from "react";
import { Image, Text, View } from "react-native";
import type { Drawing } from "../shared";
import type { Layout } from "./model";
import { t } from "../../../core/shared/words";

/** Where the workbook's pictures come from: `key` names the file version for caching. */
export interface ImageSource {
  key: string;
  load(id: string): Promise<string>;
}

interface Box { x: number; y: number; w: number; h: number }

/** Pixel position of an anchor corner, kept inside its cell since our columns are not Excel's. */
function pointAt(layout: Layout, [row, rowOff, col, colOff]: Drawing["from"]): [number, number] {
  const { colX, rowY, zoom } = layout;
  const c = Math.min(Math.max(0, col), colX.length - 1);
  const r = Math.min(Math.max(0, row), rowY.length - 1);
  const cellW = c + 1 < colX.length ? colX[c + 1] - colX[c] : Number.POSITIVE_INFINITY;
  const cellH = r + 1 < rowY.length ? rowY[r + 1] - rowY[r] : Number.POSITIVE_INFINITY;
  return [colX[c] + Math.min(colOff * zoom, cellW), rowY[r] + Math.min(rowOff * zoom, cellH)];
}

/** The drawing's anchor box on the sheet, in zoomed pixels. */
function drawingBox(layout: Layout, { from, to, ext }: Drawing): Box | null {
  if (!to && !ext) return null;
  const [x1, y1] = pointAt(layout, from), [x2, y2] = to ? pointAt(layout, to) : [x1 + ext![0] * layout.zoom, y1 + ext![1] * layout.zoom];
  const box = { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
  return box.w > 0 || box.h > 0 ? box : null;
}

/**
 * The shape's own, unturned size. For turns of 45-135 and 225-315 degrees Excel stores the anchor
 * box of the turned outline, so width and height swap.
 */
function frameOf(box: Box, rot: number): [number, number] {
  const turned = (rot >= 45 && rot < 135) || (rot >= 225 && rot < 315);
  return turned ? [box.h, box.w] : [box.w, box.h];
}

/** A picture's name has the number of its sheet in it. */
const sheetOf = (id: unknown) => /\d+/.exec(String(id))?.[0];

const SheetImage = memo(function SheetImage({ drawing, box, ox, oy, images }: { drawing: Drawing; box: Box; ox: number; oy: number; images: ImageSource }) {
  const id = drawing.image ?? "";
  const picture = useQuery({
    queryKey: ["excel-image", images.key, id],
    queryFn: () => images.load(id),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 20_000,
    retry: false,
    enabled: id !== "",
    // Once the workbook is saved, its picture from before stays until the PC has made the new one.
    placeholderData: (before, query) => (sheetOf(query?.queryKey[2]) === sheetOf(id) ? before : undefined),
  });
  const rot = drawing.rot ?? 0, [w, h] = frameOf(box, rot);
  const transform = [...(rot ? [{ rotate: `${rot}deg` }] : []), ...(drawing.flipH ? [{ scaleX: -1 }] : []), ...(drawing.flipV ? [{ scaleY: -1 }] : [])];
  const [left, top, right, bottom] = drawing.crop ?? [0, 0, 0, 0];
  const fullW = w / (1 - left - right), fullH = h / (1 - top - bottom);
  return (
    <View style={{
      position: "absolute", left: box.x + box.w / 2 - w / 2 - ox, top: box.y + box.h / 2 - h / 2 - oy, width: w, height: h, transform,
      overflow: "hidden", backgroundColor: picture.data ? undefined : "#F2F2F2", alignItems: "center", justifyContent: "center",
    }}>
      {picture.data ? <Image source={{ uri: picture.data }} resizeMode="stretch" fadeDuration={0} style={{ position: "absolute", left: -left * fullW, top: -top * fullH, width: fullW, height: fullH }} />
        : picture.isError ? <Text style={{ color: "#999999", fontSize: 11 }}>{t("Image")}</Text> : null}
    </View>
  );
});

type Point = [x: number, y: number];
function segment(key: string, [x1, y1]: Point, [x2, y2]: Point, width: number, color: string): ReactNode {
  const length = Math.hypot(x2 - x1, y2 - y1);
  return <View key={key} style={{ position: "absolute", left: (x1 + x2) / 2 - length / 2, top: (y1 + y2) / 2 - width / 2, width: length, height: width, backgroundColor: color, transform: [{ rotate: `${Math.atan2(y2 - y1, x2 - x1)}rad` }] }} />;
}

/** A filled triangle whose tip is at the end of a line that comes from `from`. */
function arrowHead(key: string, from: Point, [x, y]: Point, size: number, color: string): ReactNode {
  const angle = Math.atan2(y - from[1], x - from[0]), clear = "transparent";
  return <View key={key} style={{
    position: "absolute", left: x - Math.cos(angle) * (size / 2) - size / 2, top: y - Math.sin(angle) * (size / 2) - size / 2, width: 0, height: 0, transform: [{ rotate: `${angle}rad` }],
    borderLeftWidth: size, borderTopWidth: size / 2, borderBottomWidth: size / 2, borderLeftColor: color, borderTopColor: clear, borderBottomColor: clear,
  }} />;
}

/** A straight or elbow connector, with optional arrowheads, or a line around something. */
function lineViews(key: string, drawing: Drawing, box: Box, zoom: number, ox: number, oy: number): ReactNode[] {
  const rot = drawing.rot ?? 0, [w, h] = frameOf(box, rot), turn = (rot * Math.PI) / 180, cx = box.x + box.w / 2 - ox, cy = box.y + box.h / 2 - oy;
  const color = drawing.color ?? "#000000", width = Math.max(1, (drawing.width ?? 1) * zoom), size = Math.max(6, width * 3);
  if (drawing.around) return [<View key={key} style={{ position: "absolute", left: cx - (w + width) / 2, top: cy - (h + width) / 2, width: w + width, height: h + width,
    borderWidth: width, borderColor: color, borderRadius: drawing.around === "oval" ? "50%" : 0, transform: [{ rotate: `${rot}deg` }] }} />];
  // The path in the shape's own frame, centred on 0,0: start top left, end bottom right.
  const local: Point[] = [[-w / 2, -h / 2], ...(drawing.elbow ? [[0, -h / 2], [0, h / 2]] as Point[] : []), [w / 2, h / 2]];
  const points = local.map(([px, py]): Point => {
    const fx = drawing.flipH ? -px : px, fy = drawing.flipV ? -py : py;
    return [cx + fx * Math.cos(turn) - fy * Math.sin(turn), cy + fx * Math.sin(turn) + fy * Math.cos(turn)];
  });
  const out = points.slice(1).map((end, i) => segment(`${key}s${i}`, points[i], end, width, color));
  if (drawing.tailArrow) out.push(arrowHead(`${key}t`, points.at(-2)!, points.at(-1)!, size, color));
  if (drawing.headArrow) out.push(arrowHead(`${key}h`, points[1], points[0], size, color));
  return out;
}

/** Pictures and lines over the cells in one region, for those that reach into its area. */
export const DrawingLayer = memo(function DrawingLayer({ layout, drawings, images, r0, r1, c0, c1, ox, oy }: {
  layout: Layout; drawings: Drawing[]; images: ImageSource; r0: number; r1: number; c0: number; c1: number; ox: number; oy: number;
}) {
  const { colX, rowY, zoom } = layout, out: ReactNode[] = [];
  drawings.forEach((drawing, index) => {
    const box = drawingBox(layout, drawing);
    if (!box) return;
    // A turned shape can reach past its anchor box; allow for the larger side either way.
    const reach = Math.max(box.w, box.h) / 2, cx = box.x + box.w / 2, cy = box.y + box.h / 2;
    if (cx + reach < colX[c0] || cx - reach > colX[c1] || cy + reach < rowY[r0] || cy - reach > rowY[r1]) return;
    if (drawing.kind === "image") out.push(<SheetImage key={`d${index}`} {...{ drawing, box, ox, oy, images }} />);
    else out.push(...lineViews(`d${index}`, drawing, box, zoom, ox, oy));
  });
  return <>{out}</>;
});
