import { type ReactNode, useLayoutEffect, useState } from "react";
import { type Fiber, findPart, looked, LOOKS_MS, placeOf, type Wanted } from "./tree";

type Draw<Given> = (given: Given) => ReactNode;
interface Ways<Given> {
  /** Tells it from all else in Paseo's sidebar, by what it is given. */
  is: Wanted;
  /** What stands there now, with a `Stand` in it. `own` is how Paseo draws it. */
  draw(given: Given, own: Draw<Given>): ReactNode;
  /** Has Paseo draw it anew, which it does only when something of it changes. */
  nudge(given: Given, fiber: Fiber): void;
  /** It was found, or is gone, or was given something else. */
  told(): void;
}

/**
 * A part of Paseo's sidebar that is drawn in our way as long as our list stands there. It is found by what it is given (tree.ts), and a
 * function of ours is put where Paseo's was. Where it is not found, or once it was given back, all is as Paseo has it.
 */
export class Borrowed<Given extends object> {
  /** What Paseo gave it last, and how Paseo draws it. Nothing while it is not ours. */
  given?: Given; own?: Draw<Given>;
  private fiber?: Fiber;
  private from?: object;
  private timer?: ReturnType<typeof setTimeout>;
  private readonly places = new Set<() => void>();
  /** `name` is its heading. */
  constructor(private readonly name: string, private readonly ways: Ways<Given>) {}

  /** Whether Paseo has drawn ours by now. */
  get stands() { return !!this.own && this.places.size > 0; }

  /** Looks for it from a component of ours on, a few times. */
  look(from: object, tries = 0) {
    clearTimeout(this.timer);
    this.from = from;
    // React cuts off what is no longer drawn.
    if (!this.fiber?.return) { this.giveBack(); this.take(from); }
    if (this.own || tries === LOOKS_MS.length) looked(this.name, !!this.own);
    else this.timer = setTimeout(() => this.look(from, tries + 1), LOOKS_MS[tries]);
    this.ways.told();
  }
  private take(from: object) {
    try {
      const fiber = this.fiber = findPart(placeOf(from), this.ways.is);
      if (!fiber) return;
      const own = this.own = fiber.type as Draw<Given>, given = this.given = fiber.memoizedProps as unknown as Given;
      this.put((given: Given) => { if (!this.own) return own(given); this.given = given; return this.ways.draw(given, own); });
      this.ways.nudge(given, fiber);
    } catch { this.giveBack(); }
  }
  /** React keeps two of each. */
  private put(type: Draw<Given>) { for (const one of [this.fiber, this.fiber?.alternate]) if (one) one.type = type; }
  giveBack() {
    clearTimeout(this.timer);
    if (this.own) this.put(this.own);
    this.own = this.given = this.fiber = undefined;
    this.redraw();
  }

  redraw() { this.places.forEach(draw => draw()); }
  /** Stands in Paseo's place, and shows what `show` says by now. */
  readonly Stand = ({ given, show }: { given: Given; show(): ReactNode }) => {
    const [, draw] = useState(0);
    useLayoutEffect(() => {
      const again = () => draw(count => count + 1);
      this.places.add(again);
      return () => {
        this.places.delete(again);
        if (!this.own || this.places.size) return;
        // Paseo took it away, maybe for another one. When the whole sidebar goes it was given back before the timer.
        this.giveBack();
        this.timer = setTimeout(() => this.look(this.from!), 0);
      };
    }, []);
    useLayoutEffect(() => { if (this.own) this.ways.told(); }, [given]);
    return show();
  };
}
