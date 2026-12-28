import { Component, createElement, type FunctionComponent } from "react";
import { View } from "react-native";
import { Borrowed } from "./borrow";
import { type Fiber, looked, partOf } from "./tree";
import { t } from "../../core/shared/words";

/**
 * The rows of the plugins (mail, Windchill) on a phone. In Paseo's own list they go up with it, but over the list of a plugin it holds them still.
 * So nothing is drawn in their place (borrow.ts), and they are drawn here, as the first thing of what scrolls. The usage above them stays where
 * it is. Where they are not found they are held still as before.
 */
interface Given { items: unknown[]; onBeforeNavigate(): void }
/** What the head over them does, which folds them. */
const folding = (fiber: Fiber) => partOf(fiber, ({ memoizedProps: given }) => typeof given?.collapsed === "boolean" && typeof given.onToggle === "function")?.memoizedProps?.onToggle as (() => void) | undefined;
const NAME = t("Plugin row");
/** Far longer than Paseo takes to fold them. */
const FOLD_MS = 500;

export class PluginRows extends Component<{ /** Around the list, whose own rows are not looked through. */ place: object; /** The room that the list has at its sides, which these rows have themselves. */ edge: number }, { given: Given | null }> {
  state = { given: null as Given | null };
  private timer?: ReturnType<typeof setTimeout>;
  /** Folds them back. */
  private unfold?: () => void;
  /** They could not be drawn here, and are left alone from now on. */
  private over = false;
  private readonly rows: Borrowed<Given> = new Borrowed<Given>(NAME, {
    is: fiber => typeof fiber.type === "function" && Array.isArray(fiber.memoizedProps?.items) && typeof fiber.memoizedProps.onBeforeNavigate === "function" && !!folding(fiber),
    // They are folded, and unfolded again before anybody sees it.
    nudge: (_, fiber) => {
      const fold = folding(fiber)!;
      this.unfold = () => fold();
      this.timer = setTimeout(() => { if (!this.rows.stands) this.giveUp(); }, FOLD_MS);
      fold();
    },
    draw: (given, own) => { const theirs = own(given); return createElement(this.rows.Stand, { given, show: () => this.rows.own && this.state.given ? null : theirs }); },
    told: () => {
      const { stands, given } = this.rows;
      if (stands) this.back();
      this.setState({ given: stands && given || null });
    },
  });

  // Should Paseo's part fail here, it goes back to where it was.
  static getDerivedStateFromError() { return { given: null }; }
  componentDidCatch() { this.giveUp(); }
  componentDidMount() { this.look(); }
  componentWillUnmount() { this.leave(); }
  /** The list is drawn whenever something goes on in it, and these rows know nothing of that. */
  shouldComponentUpdate({ edge }: { edge: number }, { given }: { given: Given | null }) { return given !== this.state.given || edge !== this.props.edge; }
  componentDidUpdate(_: unknown, before: { given: Given | null }) { if (!before.given !== !this.state.given) this.rows.redraw(); }

  /** Asked for as well when the list gets another size: Paseo has none of them where no plugin has any, and that may change at any time. */
  readonly look = () => { if (!this.over) this.rows.look(this.props.place); };
  private back() { const { unfold } = this; this.unfold = undefined; unfold?.(); }
  private leave() { clearTimeout(this.timer); this.rows.giveBack(); this.back(); }
  private giveUp() { this.over = true; this.leave(); looked(NAME, false); }

  render() {
    const { state: { given }, rows: { own } } = this;
    return given && own ? createElement(View, { style: { marginHorizontal: -this.props.edge } }, createElement(own as FunctionComponent<Given>, given)) : null;
  }
}
