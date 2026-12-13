import type { Session } from "./model";
import { plainText } from "../git/paths";
import { displayTitle } from "./title";

export const sessionTitle = (row: Session) => plainText(displayTitle(row.title));

function ancestry(row: Session, directory: ReadonlyMap<string, Session>) {
  const parents: Session[] = [];
  let current = row;
  while (current.parent != null) {
    const id = current.parent;
    if (parents.length === 8 || id === row.id || parents.some((p) => p.id === id))
      return { parents, broken: true };
    const parent = directory.get(id);
    if (!parent || parent.machine !== row.machine) return { parents, missing: id, broken: true };
    parents.push(parent);
    current = parent;
  }
  return { parents, broken: false };
}

function index(rows: readonly Session[]) {
  const directory = new Map(rows.map((row) => [row.id, row]));
  const descendants = new Map<string, Session[]>();
  const paths = new Map<string, ReturnType<typeof ancestry>>();
  const unresolved = new Set<string>();
  for (const row of rows) {
    const path = ancestry(row, directory);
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
const cache = new WeakMap<readonly Session[], Families>();
const empty: Session[] = [];
export function families(rows: readonly Session[] = empty) {
  let value = cache.get(rows);
  if (!value) cache.set(rows, (value = index(rows)));
  return value;
}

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
interface TreeLine {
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
  function visit(branches: Map<string, Branch>, depth: number) {
    for (const [key, branch] of branches) {
      const { row, label, children } = branch;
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
      if (open) visit(children, depth + 1);
      else if (row && reveal.has(row.id)) {
        visit(
          new Map(
            [...children].filter(
              ([, child]) => !child.row || child.row.id === selected || reveal.has(child.row.id),
            ),
          ),
          depth + 1,
        );
      }
    }
  }
  visit(roots, 0);
  return result;
}
