import { type Fiber, looked, LOOKS_MS } from "./tree";
import { t } from "../../core/shared/words";

/** What leads from page to page. It is one for the whole app, and nothing else there can `dismissTo`. */
export interface Router { navigate(href: string): void; dismissTo(href: string): void; canGoBack(): boolean; back(): void; replace(href: string): void }
const isRouter = (one: Partial<Router> | null | undefined): one is Router => typeof one?.dismissTo === "function";
/** The state of a component is a chain of its hooks, and an effect has there what it depends on. */
interface Hook { memoizedState?: { deps?: unknown } | null; next?: Hook | null }
let router: Router | undefined, looks = 0;
/** Found in the hooks of the parts that stand around the whole app, beside each step up from here. What is inside of them is not looked through. */
export function routerNear(from: Fiber | null | undefined): Router | undefined {
  // With another arrangement it is not looked for each time the list is drawn.
  if (router || looks++ > LOOKS_MS.length) return router;
  for (let below = from; below?.return && !router; below = below.return)
    for (let beside = below.return.child; beside && !router; beside = beside.sibling)
      for (let hook = beside.memoizedState as Hook | null | undefined; hook && typeof hook === "object" && !router; hook = hook.next) {
        const deps = hook.memoizedState?.deps;
        if (Array.isArray(deps)) router = deps.find(isRouter);
      }
  if (router || looks > LOOKS_MS.length) looked(t("Start without project"), !!router);
  return router;
}
