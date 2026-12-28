import { defineRpc } from "../../host/contract";
import { z } from "zod";
import { t } from "../../core/shared/words";

const num = z.number(), text = z.string(), flag = z.boolean(), path = text.min(1);

/** A PNG or JPEG as base64, and for a light copy which 8×8 squares of it show something (`Ink` in workers/office.cs). */
const pageImage = z.object({ data: text, ink: text.optional() });

export const documentOpenRpc = defineRpc({
  name: "document.open",
  input: z.object({ path, password: text.max(255).optional(), /** Waits until all pages are known. */ whole: flag.optional() }),
  output: z.object({
    name: text,
    mtime: num,
    size: num.optional(),
    kind: z.enum(["slides", "word", "pdf"]),
    /** Pixel size of each page image. */
    pages: z.array(z.tuple([num, num])),
    /** Set when a long document was cut short. */
    truncated: flag,
    /** Word has only made the first page so far. Asking for the `whole` document tells the rest. */
    more: flag,
    /** The light image of the first page, a quick one as long as there are `more`. */
    cover: pageImage.optional(),
  }),
});

/** Longest edge of the light page used for conversion and zoom selection. */
export const LIGHT_EDGE_PX = 1500;

/** What `document.page` answers for a page the host has not drawn yet; the app asks again. */
export const PAGE_PENDING_MESSAGE = () => t("This page is still converting.");

export const documentPageRpc = defineRpc({
  name: "document.page",
  input: z.object({
    path,
    mtime: num,
    size: num.optional(),
    index: num,
    /** The light copy, at most 1500 pixels on its longest edge, for pages shown small. */
    light: flag.optional(),
  }),
  output: pageImage,
});

