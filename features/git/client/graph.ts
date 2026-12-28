/** One commit's part of the graph: how the lanes run through its row. */
export interface GraphRow {
  lane: number;
  color: number;
  /** Lanes that pass by. */
  through: Lane[];
  /** Lanes that come from the row above into this commit. */
  up: Lane[];
  /** Lanes that leave this commit for the row below, its parents. */
  down: Lane[];
  /** How many lanes the row needs. */
  width: number;
}
interface Lane { at: number; color: number }
interface Line { hash: string; color: number }

/**
 * Each commit once, the newest first and none above one that is made on it, as git's own `--date-order`: the clocks of two PCs differ, and
 * a line to a commit that is above it already would never end.
 */
export function inOrder<T extends { hash: string; parents: readonly string[]; at: number }>(commits: readonly T[]): T[] {
  const all = new Map(commits.map(commit => [commit.hash, commit])), waiting = new Map<string, number>(), placed = new Map<string, number>();
  for (const { parents } of all.values()) for (const parent of parents) waiting.set(parent, (waiting.get(parent) ?? 0) + 1);
  const order = [...all.values()].filter(({ hash }) => !waiting.has(hash));
  // It grows meanwhile: what all of its own are placed for comes to the end.
  for (const { hash, parents, at } of order) {
    const own = Math.min(at, placed.get(hash) ?? Infinity);
    placed.set(hash, own);
    for (const parent of parents) {
      placed.set(parent, Math.min(own, placed.get(parent) ?? Infinity));
      const left = waiting.get(parent)! - 1, commit = all.get(parent);
      waiting.set(parent, left);
      if (!left && commit) order.push(commit);
    }
  }
  return order.sort((a, b) => placed.get(b.hash)! - placed.get(a.hash)!);
}

/** Lays out commits given newest first. A lane keeps its place and color until it meets its commit. */
export function layoutGraph(commits: readonly { hash: string; parents: readonly string[] }[]): GraphRow[] {
  const lanes: (Line | null)[] = [];
  let colors = 0;
  const free = () => {
    const index = lanes.indexOf(null);
    return index < 0 ? lanes.length : index;
  };
  return commits.map(({ hash, parents }) => {
    const up: Lane[] = [], through: Lane[] = [], down: Lane[] = [];
    let lane = -1;
    lanes.forEach((line, at) => {
      if (line?.hash !== hash) return;
      if (lane < 0) lane = at;
      up.push({ at, color: line.color });
    });
    const color = lane < 0 ? colors++ : lanes[lane]!.color;
    for (const { at } of up) lanes[at] = null;
    if (lane < 0) lane = free();
    lanes.forEach((line, at) => { if (line) through.push({ at, color: line.color }); });
    const before = lanes.length;
    parents.forEach((parent, index) => {
      // A lane already on its way to this parent takes the line. The first parent goes straight down.
      const known = index ? lanes.findIndex(line => line?.hash === parent) : -1;
      const at = known >= 0 ? known : index ? free() : lane;
      const line = known >= 0 ? lanes[known]! : { hash: parent, color: index ? colors++ : color };
      lanes[at] = line;
      down.push({ at, color: line.color });
    });
    const width = Math.max(before, lanes.length, lane + 1);
    while (lanes.length && !lanes[lanes.length - 1]) lanes.pop();
    return { lane, color, through, up, down, width };
  });
}
