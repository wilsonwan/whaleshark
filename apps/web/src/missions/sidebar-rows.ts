import type { ListedProject } from "./use";

/** So many projects stand in the sidebar, unless more are pinned or have something new. */
const listed = 8;

/** The pinned projects in the person's order. One that has no place in it stands on top. */
function inOrder(pinned: readonly ListedProject[], order: readonly string[]) {
  const places = new Map(order.map((id, index) => [id, index]));
  const placeOf = ({ id }: ListedProject) => places.get(id) ?? -1;
  return [...pinned].sort((a, b) => placeOf(a) - placeOf(b) || b.pinnedAt! - a.pinnedAt!);
}

/** The projects that are not archived as the list has them: those that are pinned, then the others. */
function split(projects: readonly ListedProject[], order: readonly string[]) {
  const active = projects.filter(({ data }) => data.archivedAt === null);
  const pinned = inOrder(
    active.filter(({ pinnedAt }) => pinnedAt !== null),
    order,
  );
  return { pinned, others: active.filter(({ pinnedAt }) => pinnedAt === null) };
}

/** Every project that is not archived, in the order of the sidebar. */
export function inListOrder(
  projects: readonly ListedProject[],
  order: readonly string[],
): ListedProject[] {
  const { pinned, others } = split(projects, order);
  return [...pinned, ...others];
}

/** The projects of the sidebar. `projects` has the one made last first. */
export function sidebarRows(
  projects: readonly ListedProject[],
  order: readonly string[],
  open: string | undefined,
): ListedProject[] {
  const { pinned, others } = split(projects, order);
  const shown = others.filter(
    ({ key, needsYou, unread }, index) =>
      pinned.length + index < listed || needsYou > 0 || unread || key === open,
  );
  return [...pinned, ...shown];
}

/**
 * The saved order after the pinned projects got the order `pinned`. An id that is not among them
 * stays behind the one that it stood behind, as its computer may only be away.
 */
export function withOrder(saved: readonly string[], pinned: readonly string[]): string[] {
  const behind = new Map<string | undefined, string[]>();
  let last: string | undefined;
  for (const id of saved) {
    if (pinned.includes(id)) last = id;
    else behind.set(last, [...(behind.get(last) ?? []), id]);
  }
  return [undefined, ...pinned].flatMap((id) => [
    ...(id === undefined ? [] : [id]),
    ...(behind.get(id) ?? []),
  ]);
}

/** What the end of a row or of the folded list shows. The first that is true wins. */
export type Sign =
  | { kind: "asks"; count: number }
  | { kind: "working" }
  | { kind: "unread" }
  | { kind: "paused" };

export function signOf(project: {
  needsYou: number;
  /** Whether the coordinator or a thread works. */
  isWorking?: boolean;
  unread: boolean;
  isPaused?: boolean;
}): Sign | undefined {
  if (project.needsYou > 0) return { kind: "asks", count: project.needsYou };
  if (project.isWorking && !project.isPaused) return { kind: "working" };
  if (project.unread) return { kind: "unread" };
  return project.isPaused ? { kind: "paused" } : undefined;
}

export const countText = (count: number) => (count > 99 ? "99+" : String(count));

/** What the sign means, in words. A row with a number may be unread as well. */
export function signWords(sign: Sign | undefined): string | undefined {
  switch (sign?.kind) {
    case "asks":
      return `${sign.count} for you`;
    case "working":
      return "Working";
    case "unread":
      return "Something new";
    case "paused":
      return "Paused";
    default:
      return undefined;
  }
}
