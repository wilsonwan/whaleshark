import type { Session } from "./model";
import { plainText } from "../git/paths";
import { displayTitle } from "./title";

export const sessionTitle = (row: Session) => plainText(displayTitle(row.title));

type Directory = ReadonlyMap<string, Session>;
type Above = (row: Session, directory: Directory) => string | null | undefined;

const parentOf: Above = (row) => row.parent;
const listedBelow: Above = (row, directory) => {
  if (row.parent != null) return row.parent;
  return row.startedOn && directory.has(row.startedBy!) ? row.startedBy : null;
};

function ancestry(row: Session, directory: Directory, above: Above) {
  const parents: Session[] = [];
  let current = row;
  for (;;) {
    const id = above(current, directory);
    if (id == null) return { parents, broken: false };
    if (parents.length === 8 || id === row.id || parents.some((p) => p.id === id))
      return { parents, broken: true };
    const parent = directory.get(id);
    if (!parent || (current.parent != null && parent.machine !== current.machine))
      return { parents, missing: id, broken: true };
    parents.push(parent);
    current = parent;
  }
}

function index(rows: readonly Session[], above: Above) {
  const directory = new Map(rows.map((row) => [row.id, row]));
  const descendants = new Map<string, Session[]>();
  const paths = new Map<string, ReturnType<typeof ancestry>>();
  const unresolved = new Set<string>();
  for (const row of rows) {
    const path = ancestry(row, directory, above);
    paths.set(row.id, path);
    if (path.broken) unresolved.add(row.machine);
    for (const parent of path.parents) {
      let group = descendants.get(parent.id);
      if (!group) descendants.set(parent.id, (group = []));
      group.push(row);
    }
  }
  return { directory, descendants, paths, unresolved };
}

export type Families = ReturnType<typeof index>;
const empty: Session[] = [];
function cached(above: Above) {
  const cache = new WeakMap<readonly Session[], Families>();
  return (rows: readonly Session[] = empty) => {
    let value = cache.get(rows);
    if (!value) cache.set(rows, (value = index(rows, above)));
    return value;
  };
}
/** The sessions with their subagents, which live and end with them. */
export const families = cached(parentOf);
/** The same as a list shows them, also with the sessions that they started on other computers. */
export const listFamilies = cached(listedBelow);

export function runningBelow(tree: Families, id: string) {
  return (
    tree.descendants
      .get(id)
      ?.filter((child) => child.state === "working" || child.state === "needs-you") ?? []
  );
}

interface Branch {
  row?: Session;
  label: string;
  children: Map<string, Branch>;
}
export interface TreeLine {
  row?: Session;
  label: string;
  depth: number;
  key: string;
  expanded: boolean;
  expandable: boolean;
  elsewhere: boolean;
}
export function treeLines(
  rows: readonly Session[],
  tree: Families,
  expanded: ReadonlySet<string>,
  selected: string | null,
) {
  const roots = new Map<string, Branch>();
  const nodes = new Map<string, Branch>();
  const reveal = new Set(selected ? tree.paths.get(selected)?.parents.map((row) => row.id) : []);
  const pathKeys = new Set([...reveal, selected].map((id) => "session:" + id));
  for (const row of rows) nodes.set(row.id, { row, label: sessionTitle(row), children: new Map() });
  for (const row of rows) {
    const path = tree.paths.get(row.id);
    let siblings = roots;
    const parents = path?.broken && !path.missing ? [] : (path?.parents ?? []);
    const nearest = parents.findIndex((parent) => nodes.get(parent.id)?.row);
    if (nearest >= 0) siblings = nodes.get(parents[nearest]!.id)!.children;
    else if (path?.broken) {
      const key = "missing:" + JSON.stringify([row.machine, path.missing]);
      let context = roots.get(key);
      if (!context) roots.set(key, (context = { label: "Another session", children: new Map() }));
      siblings = context.children;
    }
    for (const parent of parents.slice(0, nearest < 0 ? parents.length : nearest).reverse()) {
      let branch = nodes.get(parent.id);
      if (!branch)
        nodes.set(parent.id, (branch = { label: sessionTitle(parent), children: new Map() }));
      siblings.set("session:" + parent.id, branch);
      siblings = branch.children;
    }
    siblings.set("session:" + row.id, nodes.get(row.id)!);
  }
  const result: TreeLine[] = [];
  function visit(branches: Map<string, Branch>, depth: number, pathOnly = false) {
    for (const [key, branch] of branches) {
      const { row, label, children } = branch;
      if (pathOnly && !pathKeys.has(key)) continue;
      const expandable = !!row && tree.descendants.has(row.id);
      const open = !row || expanded.has(row.id);
      result.push({
        key,
        depth,
        label,
        ...(row && { row }),
        expandable,
        expanded: open,
        elsewhere: expandable && !children.size,
      });
      if (open) visit(children, depth + 1, !row && pathOnly);
      else if (row && reveal.has(row.id)) visit(children, depth + 1, true);
    }
  }
  visit(roots, 0);
  return result;
}
