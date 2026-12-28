import { changedLayout, type LayoutChange, type MailFolder, type MailFolderLayout } from "../shared";

// Turns Outlook's flat folder list (depth-first, with depths) into the rows the folder pane
// shows, in the user's order and with closed folders' children left out. No React here.

export const EMPTY_LAYOUT: MailFolderLayout = { order: {}, expanded: {} };

/** Saves one change at a time. Those made meanwhile go together, and with them one that failed. Tells the layout the PC has after the last. */
export function layoutWriter() {
  let pending: LayoutChange | undefined;
  let running = false;
  return async (change: LayoutChange, save: (change: LayoutChange) => Promise<MailFolderLayout>) => {
    pending = changedLayout(pending, change);
    if (running) return;
    running = true;
    let saved: MailFolderLayout | undefined;
    try {
      while (pending) {
        const next: LayoutChange = pending;
        pending = undefined;
        try { saved = await save(next); }
        catch (error) {
          if (!pending) throw error;
          pending = changedLayout(next, pending);
        }
      }
    } finally {
      running = false;
    }
    return saved;
  };
}

interface Node {
  folder: MailFolder;
  children: Node[];
}

export interface FolderRow extends MailFolder {
  /** The parent's id, `""` for a mailbox. */
  parent: string;
  /** Indent level, 0 for a mailbox. */
  level: number;
  hasChildren: boolean;
  expanded: boolean;
  first: boolean;
  last: boolean;
}

interface FolderTree {
  rows: FolderRow[];
  /** Child ids per parent id, in the order shown. */
  siblings: Map<string, string[]>;
}

/** Mailboxes holding the Inbox start open; other mailboxes and every folder start closed. */
function isExpanded(folder: MailFolder, layout: MailFolderLayout): boolean {
  return layout.expanded[folder.id] ?? (folder.kind === "store" && Boolean(folder.mailbox));
}

export function indexMailFolders(folders: MailFolder[]) {
  const roots: Node[] = [];
  // path[d] is the latest node at depth d, so a folder's parent is path[depth - 1].
  const path: Node[] = [];
  for (const folder of folders) {
    const node: Node = { folder, children: [] };
    path.length = folder.depth;
    const parent = folder.depth > 0 ? path[folder.depth - 1] : undefined;
    (parent ? parent.children : roots).push(node);
    path[folder.depth] = node;
  }
  return roots;
}

/** Saved order first; folders the user never moved keep Outlook's order after them. */
function arrange(nodes: Node[], saved: string[] | undefined): Node[] {
  if (!saved?.length) return nodes;
  const rank = new Map(saved.map((id, i) => [id, i]));
  return nodes.slice().sort((a, b) =>
    (rank.get(a.folder.id) ?? saved.length) - (rank.get(b.folder.id) ?? saved.length));
}

function walk(nodes: Node[], parent: string, level: number, layout: MailFolderLayout, tree: FolderTree) {
  const ordered = arrange(nodes, layout.order[parent]);
  tree.siblings.set(parent, ordered.map((node) => node.folder.id));
  ordered.forEach((node, index) => {
    const expanded = isExpanded(node.folder, layout);
    tree.rows.push({
      ...node.folder,
      parent,
      level,
      hasChildren: node.children.length > 0,
      expanded,
      first: index === 0,
      last: index === ordered.length - 1,
    });
    if (expanded) walk(node.children, node.folder.id, level + 1, layout, tree);
  });
}

export function buildFolderTree(roots: Node[], layout: MailFolderLayout): FolderTree {
  const tree: FolderTree = { rows: [], siblings: new Map() };
  walk(roots, "", 0, layout, tree);
  return tree;
}

/** Moves a folder up (-1) or down (+1) among its siblings. */
export function moveFolder(tree: FolderTree, row: FolderRow, delta: -1 | 1): LayoutChange {
  const siblings = [...(tree.siblings.get(row.parent) ?? [])];
  const from = siblings.indexOf(row.id), to = from + delta;
  if (from < 0 || !(to in siblings)) return {};
  siblings[from] = siblings[to];
  siblings[to] = row.id;
  return { order: { [row.parent]: siblings } };
}
