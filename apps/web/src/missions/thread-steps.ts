import { openThread, wantThreadFocus } from "../sessions";
import { rowsOf, type ThreadDesk } from "./thread-desk";
import { neighbourOf } from "./thread-groups";
import { readThreadView } from "./thread-view";
import type { Thread } from "./threads";

function neighbour(desk: ThreadDesk, id: string, step: 1 | -1): Thread | undefined {
  const now = Date.now();
  return neighbourOf(id, step, desk.board.threads(), rowsOf(desk, now), readThreadView(), now);
}

export const hasNeighbour = (desk: ThreadDesk, id: string, step: 1 | -1) =>
  neighbour(desk, id, step) !== undefined;

/** Opens the thread before or after the open one in the list, with the cursor in its message box. */
export function goToNeighbour(desk: ThreadDesk, id: string, step: 1 | -1) {
  const next = neighbour(desk, id, step);
  if (!next) return;
  const { project, machine, mission } = desk;
  const from = document.activeElement;
  openThread(machine, mission, next.id, () =>
    wantThreadFocus({ project, thread: next.id, on: "box", from }),
  );
}
