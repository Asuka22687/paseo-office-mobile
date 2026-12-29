import type { PluginTheme } from "../../host/contract";
import type { ViewStyle } from "react-native";

// The values the plugin's look is made of: sizes, corners, type and colors. A new One UI or Paseo is taken over here, and what the parts
// are made of in look.tsx. No screen has numbers or colors of its own.

/** The least a finger needs, and a list row of two lines, as in Paseo's lists. */
export const TOUCH = 44, ROW = 56;
/** The top of a phone page. */
export const HEAD = 56;
/** Around what is `TOUCH` high: a finger is given the 48 that Android asks for, and nothing looks larger for it. */
export const REACH = { top: 2, bottom: 2 };
/** Paseo's corners: a mark or box, a button or field, a card or sheet part, a pill or anything round. A phone's popup and menu have those of One UI. */
export const corner = { small: 4, button: 8, card: 12, popup: 26, pill: 999 } as const;
/** What lies over a page. In a light theme both are white, and only the shadow tells them apart. */
export const lifted = { elevation: 4, shadowColor: "#000", shadowOpacity: 0.2, shadowRadius: 8, shadowOffset: { width: 0, height: 2 } } as const;
export const line = { flexDirection: "row", alignItems: "center" } as const;
/** A phone's menu lies over all of the pill that its button is in, and by so much beyond it, as One UI's do. It is as wide as its longest line, within these. */
export const cover = { x: 2, y: 6, least: 168, most: 280 } as const;
/** The drawer leaves so much of the page to be seen beside it, and is no wider than `most`. `below` is for Android's own bar, there and under a menu. */
export const drawer = { beside: 56, most: 320, below: 28 } as const;

/** How things move, in milliseconds and dp: every movement of the plugin is one of these. Who has turned animations off in Android sees none of them. */
export const motion = {
  /** Into a page, from its right by `slide`, and back out of it. It can be seen after `show`. */ enter: 220, leave: 180, slide: 32, show: 130,
  /** A menu that grows out of the corner of its button, beginning at `from` of its size, and goes again. */ open: 160, close: 100, from: 0.85,
  /** A bar or a line that comes or goes, and a row that goes back to its place. */ shift: 160,
  /** The picture under a row that is pushed far enough. */ far: 1.15,
} as const;
/** What a finger feels: `light`, `medium` or `heavy`, as the phone's own app has them, or null for nothing. `hold` is a long press that has taken hold of something, `tick` a step on the way. */
export const feels: Record<"hold" | "tick", "light" | "medium" | "heavy" | null> = { hold: "medium", tick: "light" };
/** The wave under a finger. Gray and half seen through, it shows on what is light and on what is dark. */
export const WAVE = "#80808029";
/** How long something may take before its place says that it is on its way, and how long what was done can be taken back with one press. */
export const WAIT_MS = 300, UNDO_MS = 8000;
/** How far a list goes down, and back up, before its bars go and come: a finger that rests is never quite still. How long the button to its top stays. */
export const scrolling = { down: 24, up: 8, stay: 2500 } as const;

export type Colors = PluginTheme["colors"];
/** The five text sizes, as the user chose them in Paseo's settings. A window with a pointer has them one smaller. */
export function type(theme: PluginTheme, compact = true) {
  const { sm = 12, base = 14, content = 15, lg = 16, xl = 18, code = 12 } = theme.fontSize ?? {}, less = compact ? 0 : 1;
  return { small: sm, text: base - less, name: content - less * 2, title: lg - less * 2, large: xl - less * 3, code };
}
/** How much larger than usual the user reads, for heights that have to be known before anything is drawn. */
export const reading = (theme: PluginTheme) => (theme.fontSize?.base ?? 14) / 14;

const parts = (color: string) => /^#[0-9a-f]{6}$/i.test(color) ? [1, 3, 5].map(at => parseInt(color.slice(at, at + 2), 16)) : null;
const light = (rgb: number[]) => rgb.map(value => value / 255).map(value => value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
  .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
export function contrast(a: string, b: string) {
  const [x, y] = [parts(a), parts(b)];
  if (!x || !y) return 21;
  const [low, high] = [light(x), light(y)].sort((p, q) => p - q);
  return (high + 0.05) / (low + 0.05);
}
/** White stands out more from it than black does. */
export const isDark = (color: string) => contrast(color, "#ffffff") > contrast(color, "#000000");
/** `share` of the second color over the first. One that is no #rrggbb is left as it is. */
export function mix(from: string, to: string, share: number): string {
  const [a, b] = [parts(from), parts(to)];
  return a && b ? "#" + a.map((value, at) => Math.round(value + (b[at] - value) * share).toString(16).padStart(2, "0")).join("") : from;
}
/** `share` of a color over whatever it lies on. */
export const veil = (color: string, share: number) => parts(color) ? color + Math.round(share * 255).toString(16).padStart(2, "0") : color;
export type Base = Pick<Colors, "accent" | "foreground" | "surface0" | "surface2">;
const readables = new Map<string, string>(), paints = new Map<string, Paint>(), keyOf = ({ accent, foreground, surface0, surface2 }: Base) => accent + foreground + surface0 + surface2;
/** A color, taken toward another one until it can be read on all of these. Reckoned once: every row of a list asks for the same few, and a phone takes long for one. */
function readable(color: string, toward: string, under: string[]) {
  const key = [color, toward, ...under].join(), known = readables.get(key);
  if (known) return known;
  let found = color;
  for (let share = 0; share <= 1 && under.some(ground => contrast(found, ground) < 4.5); share += 0.05) found = mix(color, toward, share);
  readables.set(key, found);
  return found;
}
/** A color for words and icons: taken toward the text color until it can be read on every surface, on a row that is picked, and on what floats. */
export const words = (color: string, colors: Base) => readable(color, colors.foreground, [colors.surface0, colors.surface2, blockColors(colors).rest, blockColors(colors).on, raised(colors)]);
/**
 * The accent for words and icons. Paseo's accent is made to lie under white text; written on a dark page it has a contrast of 3.
 * Fills keep the accent itself.
 */
export const ink = (colors: Base) => words(colors.accent, colors);

const legibles = new WeakMap<PluginTheme, PluginTheme>();
/** Paseo's theme, with the gray of its lesser words and its red taken as far as they can be read on every ground of ours: a light page is gray here, and white in Paseo. Everything that Paseo draws for us is given this one where it is registered. */
export function legible(theme: PluginTheme): PluginTheme {
  const { colors } = theme;
  let own = legibles.get(theme);
  // On a row that is picked the red would have to be so pale in some themes that it is none.
  if (!own) legibles.set(theme, own = { ...theme, colors: { ...colors, foregroundMuted: words(colors.foregroundMuted, colors), statusDanger: readable(colors.statusDanger, colors.foreground, [colors.surface0, blockColors(colors).rest, raised(colors)]) } });
  return own;
}
/** The ground of what floats over a page with nothing dimmed behind it, as One UI's menus do: a shadow and this tell it from the page. */
export const raised = (colors: Base) => isDark(colors.surface0) ? mix(blockColors(colors).rest, colors.foreground, 0.06) : colors.surface0;
export const pathPill = (colors: Base) => ({ flex: 1, minWidth: 0, height: TOUCH, ...lifted, borderRadius: corner.pill, overflow: "hidden", backgroundColor: raised(colors) } as const);
/** What lies over a page while something in front of it is to be answered. */
export const shade = ({ surface0 }: Pick<Colors, "surface0">) => `rgba(0,0,0,${isDark(surface0) ? 0.5 : 0.3})`;

/** The marks of Paseo's own list of workspaces. It does not hand them over: They have to be compared when it has others. */
export const MARKS = { light: { attention: "#299f51", failed: "#f12e2f", needs_input: "#b37824", running: "#268ae0" }, dark: { attention: "#35c264", failed: "#f7796d", needs_input: "#db932e", running: "#5caaf6" } };

/** A color as a ground for white words: the lighter ones, such as the red of a dark page, are too pale for them. */
export const ground = (color: string) => readable(color, "#000000", ["#ffffff"]);

/**
 * The rows of a list lie on the page itself, `edge` from its sides, as in Samsung's My Files. Only what has to be told from its neighbors, such as the
 * projects in the sidebar, stands in a card: far corners round it, near ones and a gap between its rows. Beside a pointer all of it is smaller.
 */
export const blockOf = (compact: boolean) => compact ? { outer: 16, inner: 4, gap: 2, apart: 10, edge: 10 } : { outer: 10, inner: 3, gap: 1, apart: 6, edge: 6 };
/** `ground` is a page or a window over it, `rest` a card on it, `over` its row under a finger or pointer, `on` the one that is open or picked, and `fill` a field or button on whatever is below it. */
interface Paint { ground: string; rest: string; over: string; on: string; fill: string }
/** A light page is white, as Paseo's windows are, and the few cards on it are gray. */
export function blockColors(colors: Base): Paint {
  const key = keyOf(colors), known = paints.get(key);
  if (known) return known;
  const { surface0, surface2, foreground, accent } = colors, dark = contrast(surface0, "#ffffff") > contrast(surface0, "#000000");
  let rest = surface2;
  // The surfaces of a dark theme are too close to each other to tell a block from the page: Material 3 has 1.14 between them.
  if (dark) { rest = surface0; for (let share = 0.03; share < 0.2 && contrast(rest, surface0) < 1.14; share += 0.01) rest = mix(surface0, foreground, share); }
  const paint = { ground: surface0, rest, over: mix(rest, foreground, 0.08), on: mix(rest, accent, dark ? 0.18 : 0.12), fill: veil(foreground, 0.07) };
  paints.set(key, paint);
  return paint;
}
/**
 * The same colors in the sidebar. Beside the page its ground is, in a light theme, the gray that cards have on a page, and there they are white. `over` the page, as
 * on a phone, it has the ground of one.
 */
export function aside(theme: PluginTheme, over: boolean): PluginTheme {
  const { colors } = theme;
  if (isDark(colors.surface0) || over) return theme;
  return { ...theme, colors: { ...colors, surface0: colors.surface2, surface2: colors.surface0 } };
}
/** The corners of one row of a card. */
export function rowCorners(compact: boolean, first: boolean, last: boolean): ViewStyle {
  const { outer, inner } = blockOf(compact), top = first ? outer : inner, bottom = last ? outer : inner;
  return { borderTopLeftRadius: top, borderTopRightRadius: top, borderBottomLeftRadius: bottom, borderBottomRightRadius: bottom };
}
/** How a row of a list lies on its page. `height` is all it takes, with the gap below it, so that a list knows where each of its rows is. */
export function rowPlace(compact: boolean, height: number): ViewStyle {
  const { gap, edge, outer } = blockOf(compact);
  return { borderRadius: compact ? outer : corner.button, height: height - gap, marginBottom: gap, marginHorizontal: edge };
}
// react-native-web reports hover in the Pressable state; native types omit it.
export const hoveredOf = (state: object) => (state as { hovered?: boolean }).hovered === true;

export type Tone = "accent" | "danger" | "warning" | "success";
export const toneOf = (colors: Colors, tone?: Tone) => tone === "accent" ? ink(colors) : tone === "danger" ? colors.statusDanger :
  tone === "warning" ? colors.statusWarning : tone === "success" ? colors.statusSuccess : colors.foregroundMuted;
