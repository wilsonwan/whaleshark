import {
  maxHubTitleLength,
  maxProjectNameLength,
  maxSessionLineLength,
  type HubNotice,
  type Notification,
  type SessionEntity,
  type SessionLine,
} from "@whaleshark/protocol";
import type { Directory } from "../directory.ts";

type Entities = Pick<Directory, "get">;
type About = Pick<Notification, "session" | "schedule" | "guest" | "change">;

/** What a notice is about, as one text. */
export function subjectOf({ session, schedule, guest, change }: About): string {
  if (change !== undefined) return `change ${change}`;
  if (guest !== undefined) return `guest ${guest}`;
  return session === undefined ? `schedule ${schedule}` : `session ${session}`;
}

/** Whether a person still has to see this. One with its own words stays. */
export function stands(notice: Notification, directory: Entities, now: number): boolean {
  if ((notice.guest ?? notice.change) !== undefined) return true;
  if (notice.schedule !== undefined) {
    const outcome = directory.get("schedule", notice.schedule)?.data.lastRun?.outcome;
    return outcome === "failed" || outcome === "starting";
  }
  const session = directory.get("session", notice.session!)?.data;
  if (!session?.unread || session.archivedAt != null) return false;
  if (session.snoozedUntil != null && session.snoozedUntil > now) return false;
  if (session.mission && notice.cause === "failed" && session.state === "done") return false;
  if (notice.request === null || session.request?.id === notice.request.id) return true;
  const { mission } = session;
  if (!mission || mission.part || session.request) return false;
  return (directory.get("mission", mission.id)?.data.needsYou ?? 0) > 0;
}

/** One line of visible text, or undefined when nothing is left. */
export function visibleLine(text: string, max: number): string | undefined {
  const line = text
    .slice(0, max * 8)
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/[\p{C}\p{Default_Ignorable_Code_Point}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  const characters = Array.from(line);
  if (characters.length <= max) return line || undefined;
  return `${characters
    .slice(0, max - 1)
    .join("")
    .trimEnd()}…`;
}

const maxThreadTitleLength = 60;

/** The title of the project that a session belongs to, and of its thread. */
function missionWords({ mission, title }: SessionEntity["data"], directory: Entities) {
  const project = mission && directory.get("mission", mission.id)?.data.title;
  if (project === undefined) return undefined;
  const part = mission?.part;
  const thread = part && (directory.get("mission-thread", part)?.data.title ?? title);
  return { project, thread: visibleLine(thread ?? "", maxThreadTitleLength) };
}

/** The notice with the words that there are for it now. */
export function withWords(
  notice: Notification,
  directory: Entities,
  automationName: (id: string) => string | undefined,
): HubNotice {
  if ((notice.guest ?? notice.change) !== undefined) return notice;
  const { id, session, schedule, cause, request, at } = notice;
  const base = { id, session, schedule, cause, request, at };
  if (schedule !== undefined)
    return { ...base, title: visibleLine(automationName(schedule) ?? "", maxHubTitleLength) };
  const data = directory.get("session", session!)?.data;
  const project = data && directory.get("project", data.project)?.data.name;
  const kind: SessionLine["kind"] = cause === "needs-you" ? "request" : "answer";
  const line = data?.line?.kind === kind ? data.line.text : "";
  const words = data && missionWords(data, directory);
  const said = words?.thread
    ? [words.thread, line || (kind === "request" ? "Needs you" : "")].filter(Boolean).join(": ")
    : line;
  return {
    ...base,
    title: visibleLine(words?.project ?? data?.title ?? "", maxHubTitleLength),
    project: visibleLine(project ?? "", maxProjectNameLength),
    text: visibleLine(said, maxSessionLineLength),
  };
}
