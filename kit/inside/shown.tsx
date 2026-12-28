import { Component, type ReactElement, type ReactNode } from "react";
import { contextOf, placeOf } from "./tree";

type Told = ReactElement<{ value?: unknown; children?: unknown }> | null | undefined;
/** Whether `children` stand in there, straight or in more that is told by a yes or no: Paseo tells two things there, one within the other. */
const holds = (own: unknown, children: unknown): boolean => own === children || typeof (own as Told)?.props?.value === "boolean" && holds((own as Told)!.props.children, children);

/**
 * Whether what this stands in can be seen. Paseo keeps a closed sidebar, the workspaces left behind and the tabs behind another mounted,
 * and tells only its own parts of it: with a yes or no around the very children of a parent that is `active` or not. Where there is
 * none of these, nothing hides it.
 */
export class Shown extends Component<{ children(shown: boolean): ReactNode }> {
  render() {
    for (let at = placeOf(this)?.return; at; at = at.return) {
      const own = at.memoizedProps, over = at.return?.memoizedProps;
      if (typeof own?.value !== "boolean" || typeof over?.active !== "boolean" || !holds(own.children, over.children)) continue;
      const { Consumer } = contextOf<boolean>(at)!;
      return <Consumer>{this.props.children}</Consumer>;
    }
    return this.props.children(true);
  }
}
