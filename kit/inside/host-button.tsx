import { Component, createElement, type ReactNode } from "react";
import { View } from "react-native";
import { Borrowed } from "./borrow";
import { looked } from "./tree";
import { t } from "../../core/shared/words";

/**
 * Paseo's own button of its PCs over the list on a phone. By itself it is a picture that leads to their settings. While this list stands in the
 * sidebar it says which PC is shown and brings the choice of another, as the list has no line to spare for that. Where it is not found (borrow.ts)
 * the button stays as it is, and the first line of our list does the same.
 */
interface Given { open: boolean; onOpenChange(open: boolean): void; onOpenHostSettings(id: string): void; onAddHost?(): void; onManageHosts?(): void; children?: ReactNode }

const NAME = t("Host button");

/** Around Paseo's sidebar nothing catches a failure: one of ours would take the whole app with it. */
class Face extends Component<{ theirs: ReactNode; failed(): void; children?: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.failed(); }
  render() { return this.state.failed ? this.props.theirs : this.props.children; }
}

interface Props { /** Stands in the button. Without it the button is Paseo's. */ face?: ReactNode; /** The list, which is told whether the button was found, and where it stands itself. */ children(found: boolean, place: object): ReactNode }
/** Stands around the whole list, whose many rows are not looked through that way. */
export class HostButton extends Component<Props, { found: boolean }> {
  state = { found: false };
  /** Ours failed there: the button is Paseo's from now on. */
  private over = false;
  private readonly button: Borrowed<Given> = new Borrowed<Given>(NAME, {
    is: ({ type, memoizedProps: given }) => typeof type === "function" && typeof given?.open === "boolean" && typeof given.onOpenHostSettings === "function",
    // Ours keeps it shut meanwhile.
    nudge({ onOpenChange }) { onOpenChange(true); setTimeout(() => onOpenChange(false), 0); },
    draw: (given, own) => own({ ...given, open: false, children: createElement(this.button.Stand, { given, show: () => this.button.own && this.props.face ? createElement(Face, { theirs: given.children, failed: this.giveUp }, this.props.face) : given.children }) }),
    told: () => { const found = !!this.button.own; if (found !== this.state.found) this.setState({ found }); },
  });

  componentDidMount() { this.look(); }
  componentWillUnmount() { this.button.giveBack(); }
  componentDidUpdate({ face }: Props) { if (!face !== !this.props.face) this.look(); else this.button.redraw(); }
  /** What Paseo's own list leads to. */
  get doors(): Pick<Given, "onAddHost" | "onManageHosts" | "onOpenHostSettings"> | undefined { return this.button.given; }
  private look = () => {
    if (this.props.face && !this.over) return this.button.look(this);
    this.button.giveBack();
    if (this.state.found) this.setState({ found: false });
  };
  private giveUp = () => { this.over = true; this.look(); looked(NAME, false); };

  render() { return createElement(View, { style: { flex: 1, minHeight: 0 }, onLayout: this.look }, this.props.children(this.state.found, this)); }
}
