import { type Folder, parent } from "../shared";

export type Crumb = { path: string; id?: string };
const cabinet = { path: "/Default", id: "/Default" };
const products = cabinet.path + "/Products";
export const startTrail: Crumb[] = [cabinet, { path: products }];
export const inProducts = (path: string) => path === products || path.startsWith(products + "/");

/** The way to an opened folder. A search result can lie several folders deeper; the PC knows the IDs of those between. */
export function enterFolder(trail: Crumb[], { path, id }: Folder): Crumb[] {
  if (parent(path) === trail[trail.length - 1].path) return [...trail, { path, id }];
  const next: Crumb[] = [cabinet];
  for (const segment of parent(path).split("/").slice(2)) next.push({ path: next[next.length - 1].path + "/" + segment });
  return [...next, { path, id }];
}
