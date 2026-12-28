import { defineRpc } from "../../host/contract";
import { z } from "zod";
import { repeatable } from "../../core/shared/repeat";
import { t } from "../../core/shared/words";

const text = z.string();
const id = text.max(256);
const item = z.object({
  number: text, name: text, version: text, state: text, kind: text, key: text, vendor: text, modified: text, description: text,
});
export type WcItem = z.infer<typeof item>;
const folder = z.object({ path: text, id, info: text, modified: text, description: text });
export type Folder = z.infer<typeof folder>;
export type Row = Folder | WcItem;

export const columns = () => ({ name: t("Name"), modified: t("Modified##3"), description: t("Description") });
const sort = z.object({ field: z.enum(["name", "modified", "description"]), descending: z.boolean() });
export type Sort = z.infer<typeof sort>;
const collator = new Intl.Collator("ko", { numeric: true, sensitivity: "base" });
export const parent = (path: string) => path.slice(0, path.lastIndexOf("/"));
export const leaf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const name = (row: Row) => "path" in row ? leaf(row.path) : row.number;

// Sort folders separately from their contents. Missing metadata always comes last.
// Only pass fresh arrays. Never sort the tree or cached RPC results in place.
export function sortRows<T extends Row>(rows: T[], { field, descending }: Sort): T[] {
  return rows.sort((a, b) => {
    if (("path" in a) !== ("path" in b)) return "path" in a ? -1 : 1;
    const x = field === "name" ? name(a) : a[field];
    const y = field === "name" ? name(b) : b[field];
    if (!!x !== !!y) return x ? -1 : 1;
    const order = (descending ? -1 : 1) * collator.compare(x, y);
    return (order || field === "name") ? order : collator.compare(name(a), name(b));
  });
}

/**
 * The drawing that shares a line with its part: it has the part's number, as it is or with a drawing's ending such as `.idw`, and nothing
 * else in the list has it. With three or more of one number nobody can tell which belong together, so each keeps its own line.
 */
const drawn = (item: WcItem) => (isCad(item) ? item.number.replace(/\.(?:idw|dwg|drw|slddrw)$/i, "") : item.number).toLowerCase();
export function pairRows(rows: Row[]): Map<Row, WcItem> {
  const same = new Map<string, WcItem[]>(), pairs = new Map<Row, WcItem>();
  for (const row of rows) if (!("path" in row)) {
    const number = drawn(row), items = same.get(number);
    if (items) items.push(row); else same.set(number, [row]);
  }
  for (const items of same.values()) {
    const part = items.find(({ key }) => key.includes("wt.part.WTPart:")), cad = items.find(isCad);
    if (items.length === 2 && part && cad) pairs.set(part, cad);
  }
  return pairs;
}
export const isCad = ({ key }: WcItem) => key.includes("wt.epm.EPMDocument:");

const word = text.min(1).max(200).regex(/^[^\r\n]*$/);
/** Keeps the account on the PC once Windchill accepts it. `false` where Windchill could not be asked. */
export const wcAccount = defineRpc({ name: "windchill.account", input: z.object({ user: word, pass: word }), output: z.boolean() });

/** What the PC remembers of one folder below Products, or `null` if it is not there. */
export const wcTree = repeatable(defineRpc({
  name: "windchill.tree", input: z.object({ path: text, refresh: z.boolean() }), output: z.object({ id, folders: z.array(folder) }).nullable(),
}));
/** The first `limit` of all remembered folders with every word of `q`. */
export const wcFind = repeatable(defineRpc({
  name: "windchill.find", input: z.object({ q: text.trim().min(1).max(150), sort, limit: z.number().int().positive() }),
  output: z.object({ total: z.number(), folders: z.array(folder) }),
}));
export const wcFolder = repeatable(defineRpc({
  name: "windchill.folder", input: z.object({ id }),
  output: z.object({ items: z.array(item), folders: z.array(z.object({ id, name: text, info: text, description: text, modified: text })) }),
}));

const searchLimit = (q: string) => q.trimStart().startsWith("=") ? 4096 : 150;
/** Keep the first spelling and ordering. Never split a pasted part number at the input limit. */
export function searchInput(input: string) {
  const text = input.trim(), exact = text.startsWith("="), values = new Map<string, string>();
  for (const field of exact ? text.slice(1).split(/[,\t\r\n]/) : []) {
    const part = field.trim(), key = part.toLowerCase();
    if (part && !values.has(key)) values.set(key, part);
  }
  const numbers = [...values.values()], q = exact ? "=" + numbers.join(",") : text, limit = searchLimit(q);
  const warning = q.length > limit ? t("Query is too long. Split it into {0} characters or fewer.", limit)
    : q === "=" ? t("Enter part numbers after =.") : "";
  return { q, exact, numbers, warning };
}
/** Several part numbers that came without an equal sign, and so were looked for as words of one part. Some have a space in them, as PIN 3, so they are only offered one by one where nothing was found. */
export function eachOf(q: string): string[] {
  const parts = q.startsWith("=") ? [] : q.split(/[\s,;]+/).filter(Boolean);
  return parts.length > 1 && parts.every(part => /\d/.test(part)) ? parts : [];
}
/** What windchill.py `search` finds of each at most. */
export const MOST = { parts: 50, cads: 40 };
export const wcSearch = repeatable(defineRpc({
  name: "windchill.search", input: z.object({ q: text.trim().min(1).refine(q => q.length <= searchLimit(q)) }), output: z.array(item),
}));

// WTPart ID, number, description, revision, vendor and quantity. Materialize an item only on tap.
const bomRow = z.tuple([id, text, text, text, text, text]);
export type BomRow = z.infer<typeof bomRow>;
/** Which part of a row a BOM is sorted by. */
export type BomOrder = { by: 1 | 2 | 3 | 4 | 5; descending: boolean };
/** Always a new array: the rows of a query are never sorted in place. What has nothing there comes last. */
export const sortBom = (rows: BomRow[], { by, descending }: BomOrder) => [...rows].sort(({ [by]: a }, { [by]: b }) =>
  !a !== !b ? a ? -1 : 1 : (descending ? -1 : 1) * (by === 5 && parseFloat(a) - parseFloat(b) || collator.compare(a, b)));
const partRequest = z.object({ id, number: text.trim().min(1).max(512) });
export const wcBom = repeatable(defineRpc({
  name: "windchill.bom", input: partRequest,
  output: z.object({ root: z.object({ number: text, version: text }).nullable(), rows: z.array(bomRow) }),
}));

/** A surface for the 3D viewer: `data` is gzip in base64, `bytes` long and `unpacked` when opened. */
const mesh = z.object({ meta: z.unknown(), bytes: z.number(), unpacked: z.number(), data: text });
export type Mesh = z.infer<typeof mesh>;
export const wcPreview = repeatable(defineRpc({
  name: "windchill.preview", input: partRequest,
  output: z.array(z.object({
    id, name: text, version: text, stale: z.boolean(), /** Windchill did not tell what files it has. */ failed: z.boolean().optional(), picture: text, mesh: mesh.nullable(),
    files: z.array(z.object({ id, name: text, size: z.number() })),
  })),
}));
/** Windchill files larger than this are not opened or saved. */
export const FILE_LIMIT = 200 * 1024 * 1024;
const drawing = z.object({ id, file: id, name: text, size: z.number(), /** Converted before the design was changed. */ stale: z.boolean().optional() });
export type Drawing = z.infer<typeof drawing>;
/** The files offered for several items, without pictures. `null` where one could not be read. Few at a time, as each takes a moment. */
export const DRAWINGS_BATCH = 6;
export const wcDrawings = repeatable(defineRpc({
  name: "windchill.drawings", input: z.object({ items: z.array(partRequest).min(1).max(DRAWINGS_BATCH) }),
  output: z.array(z.array(drawing).nullable()),
}));
/** Saves files under their own names in `to`, or in a folder of the plugin to send them on. Returns a job (`folders.job`). */
export const wcSave = defineRpc({
  name: "windchill.save", input: z.object({ files: z.array(drawing).min(1).max(10_000), to: text.min(1).optional() }), output: text,
});

const asset = z.object({ id, file: id }), viewed = asset.extend({ /** Any name that no other device has. */ device: text.max(64).optional() });
export const wcAsset = repeatable(defineRpc({ name: "windchill.asset", input: viewed, output: text }));
/** Stops a download from Windchill that is waiting or running, unless another device or a job wants the file too. */
export const wcCancel = defineRpc({ name: "windchill.cancel", input: viewed, output: z.boolean() });
export const wcTransfer = defineRpc({
  name: "windchill.transfer", input: asset, output: z.object({ received: z.number(), total: z.number() }).nullable(),
});
