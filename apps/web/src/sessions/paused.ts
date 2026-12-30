import type { SessionSource } from "./data";
import { ownerOf } from "./owner";
import { families } from "./subagents";
import { missionsOf } from "./thread-session";

/** Whether the project that a session belongs to is paused, so that nothing can be sent to it. */
export function isInPausedProject(source: SessionSource, session: string): boolean {
  const tree = families(source.getState()?.sessions);
  const row = tree.directory.get(session);
  const owner = row && ownerOf(row, tree);
  if (owner?.kind !== "mission") return false;
  const { rows } = missionsOf(source, owner.session.machine)?.snapshot() ?? {};
  const data = rows?.get(owner.id)?.data;
  return !!data?.pausedAt && data.archivedAt === null;
}

/** Calls `paused` each time something changes while the session is in a paused project. */
export function whilePaused(source: SessionSource, session: string, paused: () => void) {
  const look = () => {
    if (isInPausedProject(source, session)) paused();
  };
  const tree = families(source.getState()?.sessions);
  const row = tree.directory.get(session);
  const machine = row && (ownerOf(row, tree)?.session ?? row).machine;
  const stops = [
    source.subscribe(look),
    machine === undefined ? undefined : missionsOf(source, machine)?.subscribe(look),
  ];
  return () => {
    for (const stop of stops) stop?.();
  };
}
