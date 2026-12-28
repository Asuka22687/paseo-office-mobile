// What a menu is made of, without React.
export interface MenuItem {
  id: string; label: string; icon: string; danger?: boolean; disabled?: boolean; onSelect(): void;
  /** It is what is chosen now. */
  on?: boolean;
  /** The shortcut that does the same: an action Paseo knows, or a key of the list. */
  action?: string; keys?: string;
  /** What stands at its end: some words, and how many things there wait for the user. */
  note?: string; count?: number;
}
export const item = (id: string, label: string, icon: string, onSelect: () => void, on?: boolean): MenuItem => ({ id, label, icon, onSelect, on });

/** Where something stands on the screen. */
export interface Box { left: number; top: number; width: number; height: number }
/** `box` is the button that it unfolds under. One without is asked for by a row of a list, and opens where that was touched. */
export interface MenuState { title: string; pageX: number; pageY: number; box?: Box; groups: MenuItem[][] }
/** What was pressed, as it is told to who opens a menu there. */
export type Pressed = { nativeEvent: { pageX: number; pageY: number }; currentTarget?: unknown };
type Part = { id?: string; parentElement?: Part | null; getBoundingClientRect?(): Box };
/** The `id` of a view around buttons that look like one. The menu of any of them covers it whole. */
export const PILL = "pill";
const pillOf = (button: Part) => { for (let at: Part | null | undefined = button, up = 0; at && up < 6; at = at.parentElement, up++) if (at.id === PILL) return at; return button; };
/** Where a menu opens that a button is pressed for. It has to be asked for while the press is being told. */
export const under = ({ nativeEvent: { pageX, pageY }, currentTarget }: Pressed) => ({ pageX, pageY, box: currentTarget ? pillOf(currentTarget).getBoundingClientRect?.() : undefined });
// react-native-web forwards onContextMenu to the DOM; React Native's types do not declare it.
type ContextMenuEvent = { preventDefault(): void; nativeEvent: { pageX: number; pageY: number } };
export const contextMenuProps = (handler: (event: ContextMenuEvent) => void): Record<never, never> => ({ onContextMenu: handler });
export const suppressContextMenu = contextMenuProps(event => event.preventDefault());
