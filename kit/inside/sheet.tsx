import { cloneElement, Component, type ComponentProps, type ReactElement, type ReactNode } from "react";
import { Modal } from "../../host/ui";
import { looked, placeOf, provider } from "./tree";
import { t } from "../../core/shared/words";

type Content = Omit<ComponentProps<typeof Modal.Content>, "children">;

/** Is drawn after `SheetContent`, which knows by then which of the two it is. */
const Later = ({ children }: { children(): ReactNode }) => children();

/**
 * What a sheet of Paseo holds. By itself a sheet comes up to two thirds of the screen whatever is in it, under a bar with its title and a
 * button, and a plugin has no say in that. The part it is made of can be told, though: what `Modal.Content` returns is given `heights`
 * (in points or "90%", the first is where it stops), and is `bare`, without that bar. A Paseo that returns something else is left as it is.
 */
export function SheetContent({ heights, children, ...content }: Content & { heights?: (number | string)[]; children(bare: boolean): ReactNode }) {
  const Own = Modal.Content;
  if (typeof Own !== "function" || Own.prototype?.isReactComponent) return <Own {...content}>{children(false)}</Own>;
  let bare = false;
  // What Paseo has around this stays: since 0.22.5 that is how a link in a sheet closes it.
  const made = (Own as (props: ComponentProps<typeof Own>) => ReactElement<Record<string, unknown>> | null)({ ...content, children: <Later>{() => children(bare)}</Later> });
  looked(t("Bottom sheet"), bare = !!made?.props && "header" in made.props && "visible" in made.props);
  return bare ? cloneElement(made!, { header: undefined, showCloseButton: false, snapPoints: heights }) : made;
}

/** Tells how much of the screen's lower end the phone keeps for itself. Paseo knows, and provides it to everything on its screens. */
export class BottomEdge extends Component<{ found(height: number): void }> {
  componentDidMount() {
    try {
      const edges = provider(placeOf(this), value => ["top", "right", "bottom", "left"].every(side => typeof value[side] === "number"))?.memoizedProps?.value;
      this.props.found((edges as { bottom: number } | undefined)?.bottom ?? 24);
    } catch { /* The last row is a little lower then, and can be scrolled to. */ }
  }
  render() { return null; }
}
