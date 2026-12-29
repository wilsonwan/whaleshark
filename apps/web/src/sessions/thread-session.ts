import type { MissionPlace } from "../history/history";
import type { SessionSource } from "./data";
import type { Session } from "./model";

/** The key under which a project is kept in this window. */
export const projectKey = ({ machine, id }: Pick<MissionPlace, "machine" | "id">) =>
  `${machine}/${id}`;

const wholeId = (source: SessionSource, machine: string, id: string) =>
  source.forMachine ? `${machine}/${id}` : id;

const missionsOf = (source: SessionSource, machine: string) =>
  (source.forMachine?.(machine) ?? source).missions;

/**
 * The id of the session that a thread has. The project says it. While that was not read since it
 * changed, the newest session of the part counts.
 */
export function threadSession(
  source: SessionSource,
  { machine, id, thread }: MissionPlace,
): string | undefined {
  if (thread === undefined) return undefined;
  const store = missionsOf(source, machine);
  const detail = store?.known(id);
  if (detail && !store!.isOutdated(id)) {
    const session = detail.parts.find((part) => part.id === thread)?.session;
    return session ? wholeId(source, machine, session) : undefined;
  }
  let newest: Session | undefined;
  for (const row of source.getState()?.sessions ?? []) {
    if (row.machine !== machine || row.mission?.id !== id || row.mission.part !== thread) continue;
    if (row.parent == null && (!newest || row.created >= newest.created)) newest = row;
  }
  return newest?.id;
}

/** The id of the session of the chat of a project. */
export function coordinatorOf(source: SessionSource, { machine, id }: MissionPlace) {
  const session = missionsOf(source, machine)?.snapshot().rows.get(id)?.data.session;
  return session ? wholeId(source, machine, session) : undefined;
}

/** The place of the thread that a session is the session of. Undefined for every other session. */
export function threadOf(source: SessionSource, session: Session): MissionPlace | undefined {
  const { machine, mission } = session;
  if (mission?.part === undefined || session.parent != null) return undefined;
  if (!missionsOf(source, machine)?.snapshot().rows.has(mission.id)) return undefined;
  const place = { kind: "mission", machine, id: mission.id, thread: mission.part } as const;
  return threadSession(source, place) === session.id ? place : undefined;
}
