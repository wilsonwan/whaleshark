import type { ListedProject } from "../missions";
import { friendsSource } from "./missions";

/** A project as the lists have it, whose key is its name. */
export function listedProject(
  title: string,
  {
    createdAt = 0,
    archivedAt = null,
    ...fields
  }: Partial<ListedProject> & { createdAt?: number; archivedAt?: number | null } = {},
): ListedProject {
  const source = friendsSource();
  const store = source.missions!;
  const [row] = store.snapshot().rows.values();
  return {
    key: title,
    machine: "local",
    id: title,
    store,
    source,
    data: { ...row!.data, title, createdAt, archivedAt },
    coordinator: undefined,
    pinnedAt: null,
    unread: false,
    isAway: false,
    isBusy: false,
    isRestarting: false,
    needsYou: 0,
    working: 0,
    isCoordinating: false,
    active: 0,
    ...fields,
  };
}
