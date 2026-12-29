import {
  defaultMissionNotices,
  missionNoticeLevels,
  type Entity,
  type MissionNoticeLevel,
  type Notification,
  type SessionEntity,
} from "@whaleshark/protocol";

/** What happens in a mission that a person can be told of. */
export type MissionMoment =
  | "thread-asks"
  | "thread-question"
  | "thread-failed"
  | "thread-ended"
  | "coordinator-asks"
  | "ask-blocks"
  | "coordinator-failed"
  | "goal-reached"
  | "message";

const ofThreads = ["thread-asks", "thread-question", "thread-failed"] as const;
const ofCoordinator = [
  "coordinator-asks",
  "ask-blocks",
  "coordinator-failed",
  "goal-reached",
] as const;

const told: Record<MissionNoticeLevel, readonly MissionMoment[]> = {
  all: [...ofThreads, "thread-ended", ...ofCoordinator, "message"],
  "coordinator-and-needs-you": [...ofThreads, ...ofCoordinator, "message"],
  coordinator: [...ofCoordinator, "message"],
  "needs-you": [...ofThreads, ...ofCoordinator],
  nothing: [],
};

/** The level that a stored word has. None, and one of a later version, work as the default. */
export const noticeLevel = (stored: string | undefined): MissionNoticeLevel =>
  missionNoticeLevels.find((level) => level === stored) ?? defaultMissionNotices;

/** Whether a mission with this level tells the person of what happened. */
export const tells = (level: string | undefined, moment: MissionMoment): boolean =>
  told[noticeLevel(level)].includes(moment);

type Session = SessionEntity["data"];

/** Whether the person neither read, archived nor snoozed the session that changed. */
export const isUnseen = (before: Session | undefined, current: Session, now: number): boolean =>
  !!current.unread &&
  current.archivedAt == null &&
  !!before &&
  before.archivedAt == null &&
  (before.snoozedUntil == null || before.snoozedUntil <= now);

function asksPerson(
  { id, data: { mission, parent } }: SessionEntity,
  request: NonNullable<Session["request"]>,
  level: string | undefined,
  personOnlyQuestion?: (session: string, request: string) => boolean,
): boolean {
  if (!mission) return true;
  if (!mission.part) return tells(level, "coordinator-asks");
  if (request.kind !== "question") return tells(level, "thread-asks");
  return !!parent && !!personOnlyQuestion?.(id, request.id) && tells(level, "thread-question");
}

function endsForPerson({ mission, state, limitWait }: Session, level: string | undefined): boolean {
  if (!mission) return true;
  if (mission.part) return tells(level, "thread-ended");
  return state === "error" && !limitWait && tells(level, "coordinator-failed");
}

/**
  A new notification replaces the standing one. "end" removes it and undefined leaves it alone. With
  `own`, the agent began the last turn by itself: its end wakes nobody who has not yet seen that an
  earlier turn finished. `level` is how much the mission of the session notifies. What its coordinator
  has to say after a turn that ended well, and what it leaves to the person, is not decided here.
*/
export function notificationFor(
  previous: SessionEntity | undefined,
  current: SessionEntity,
  now: number,
  standing?: Pick<Notification, "request" | "cause">,
  own = false,
  personOnlyQuestion?: (session: string, request: string) => boolean,
  level?: string,
) {
  const before = previous?.data;
  const { state, unread, archivedAt, request, snoozedUntil, mission } = current.data;
  if (!unread || archivedAt != null) return standing ? "end" : undefined;

  if (before && isUnseen(before, current.data, now)) {
    if (
      state === "needs-you" &&
      request &&
      (before.state !== "needs-you" || before.request?.id !== request.id) &&
      asksPerson(current, request, level, personOnlyQuestion)
    ) {
      return { cause: "needs-you", request: { id: request.id, kind: request.kind } } as const;
    }
    if (
      current.data.parent == null &&
      endsForPerson(current.data, level) &&
      (before.state === "working" || before.state === "needs-you")
    ) {
      if (state === "done" && own && standing?.cause === "finished") return;
      if (state === "done") return { cause: "finished", request: null } as const;
      if (state === "error") return { cause: "failed", request: null } as const;
    }
  }

  if (standing && snoozedUntil != null && snoozedUntil > now) return "end";
  if (standing?.request && standing.request.id !== request?.id) return "end";
  if (mission && standing?.cause === "failed" && state === "done") return "end";
}

type ScheduleEntity = Extract<Entity, { kind: "schedule" }>;

const lastRun = (entity: ScheduleEntity | undefined) =>
  entity && !("removed" in entity.data) ? entity.data.lastRun : undefined;

/**
  A failed run of an automation makes a notification, and its next run's end, or its removal, ends
  it. Automations already there when the server starts make none.
*/
export function scheduleNotificationFor(
  previous: ScheduleEntity | undefined,
  current: ScheduleEntity,
) {
  if ("removed" in current.data) return "end" as const;
  const run = current.data.lastRun;
  const before = lastRun(previous);
  if (!previous || !run || (before?.outcome === run.outcome && before.at === run.at)) return;
  if (run.outcome === "failed") return { cause: "automation-failed", request: null } as const;
  if (run.outcome !== "starting") return "end" as const;
}
