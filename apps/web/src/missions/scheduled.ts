import type { Schedule } from "@whaleshark/protocol";
import type { Detail, Row } from "../schedules";
import type { MissionDetail, Session } from "../sessions";

/** The sessions of a project, by their ids in the list of the app. */
export interface ProjectSessions {
  project: string;
  ids: ReadonlySet<string>;
  /** Gives the id in that list of a session of the project's computer. */
  whole: (id: string) => string;
}

/** Its coordinator, the sessions of its threads, and those in the list that say they are its own. */
export function sessionsOfProject(
  { mission, parts }: Pick<MissionDetail, "mission" | "parts">,
  {
    machine,
    all,
    whole,
  }: { machine: string; all: readonly Session[]; whole: ProjectSessions["whole"] },
): ProjectSessions {
  const named = [mission.session, ...parts.map(({ session }) => session)];
  const marked = all.filter((row) => row.machine === machine && row.mission?.id === mission.id);
  return {
    project: mission.id,
    ids: new Set([
      ...named.flatMap((id) => (id === null ? [] : [whole(id)])),
      ...marked.map(({ id }) => id),
    ]),
    whole,
  };
}

export const sameSessions = (a: ProjectSessions, b: ProjectSessions) =>
  a.project === b.project &&
  a.whole === b.whole &&
  a.ids.size === b.ids.size &&
  [...a.ids].every((id) => b.ids.has(id));

/** Whether an automation continues a session of the project, or was made by one. */
export function belongsTo(
  { target, createdBy }: Pick<Schedule, "target" | "createdBy">,
  { ids, whole }: ProjectSessions,
) {
  const continues = target.kind === "self" && ids.has(whole(target.session));
  return continues || (createdBy.kind === "agent" && ids.has(whole(createdBy.session)));
}

export interface ScheduledItem {
  row: Row;
  value: Detail;
}

const rankOf = ({ enabled, nextDueAt }: Row["data"]) => (!enabled ? 2 : nextDueAt === null ? 1 : 0);

const compared = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Those that will run, the soonest first, then those without a next time, then those that are off. */
export function byNextRun(a: ScheduledItem, b: ScheduledItem) {
  const rank = rankOf(a.row.data);
  return (
    rank - rankOf(b.row.data) ||
    (rank === 0 ? a.row.data.nextDueAt! - b.row.data.nextDueAt! : 0) ||
    a.value.name.localeCompare(b.value.name) ||
    compared(a.row.id, b.row.id)
  );
}
