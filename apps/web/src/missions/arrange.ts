import type { ListSort } from "./list-view";
import type { ListedProject } from "./use";

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const compareNames = (a: ListedProject, b: ListedProject) =>
  byName.compare(a.data.title, b.data.title) || (a.key < b.key ? -1 : 1);

const orders: Record<ListSort, (a: ListedProject, b: ListedProject) => number> = {
  active: (a, b) => b.active - a.active || compareNames(a, b),
  created: (a, b) => b.data.createdAt - a.data.createdAt || compareNames(a, b),
  name: compareNames,
};

/** The keys of the projects as the page shows them. */
export interface CardOrder {
  pinned: readonly string[];
  others: readonly string[];
}

export function cardOrder(
  projects: readonly ListedProject[],
  { sort, archived }: { sort: ListSort; archived: boolean },
): CardOrder {
  const shown = projects
    .filter(({ data }) => archived || data.archivedAt === null)
    .sort(orders[sort]);
  const keysOf = (isPinned: boolean) =>
    shown.filter(({ pinnedAt }) => (pinnedAt !== null) === isPinned).map(({ key }) => key);
  return { pinned: keysOf(true), others: keysOf(false) };
}

/** `before` with only what is still in `now`. What came meanwhile stands at the end. */
export function heldOrder(before: CardOrder, now: CardOrder): CardOrder {
  const known = new Set([...before.pinned, ...before.others]);
  const current = [...now.pinned, ...now.others];
  const left = new Set(current);
  return {
    pinned: before.pinned.filter((key) => left.has(key)),
    others: [
      ...before.others.filter((key) => left.has(key)),
      ...current.filter((key) => !known.has(key)),
    ],
  };
}

const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

/** Whether a name has the text in it, whatever its case and accents. */
export const isNamedLike = (title: string, text: string) =>
  plain(title).includes(plain(text.trim()));
