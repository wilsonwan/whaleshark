import { untilWoken } from "@whaleshark/protocol";
import type { waitingBelow } from "./arrangement";
import { Dot, rowSentence, stateText } from "./look";
import { isBack, requestLabels, type Section, type Session } from "./model";
import { sinceText, untilText } from "./time";

export function rowTime(session: Session, section: Section, now: number): string {
  if (section === "snoozed" && session.snoozedUntil !== null) {
    if (session.snoozedUntil === untilWoken) return "Until you wake it";
    return untilText(session.snoozedUntil, now);
  }
  if (section === "archived" && session.archivedAt !== null) {
    return sinceText(session.archivedAt, now);
  }
  return sinceText(session.lastActivity, now);
}

export type Waiting = NonNullable<ReturnType<typeof waitingBelow>>;

export function requestText({ first, kind }: Waiting) {
  return kind === "secret" || first.line?.kind !== "request"
    ? requestLabels[kind]
    : rowSentence(first).text;
}

export function waitingText(waiting: Waiting) {
  return `A subagent needs you: ${requestText(waiting)}${waiting.more ? ` · ${waiting.more} more` : ""}`;
}

export function StateMark({
  session,
  waiting,
  section,
  now,
  sidebar,
}: {
  session: Session;
  waiting?: Waiting | undefined;
  section: Section;
  now: number;
  sidebar?: boolean | undefined;
}) {
  if (section === "needs-you" || section === "sessions") {
    if (waiting || session.request)
      return (
        <Dot
          look="asks"
          title={
            waiting
              ? `${waitingText(waiting)}. This session: ${stateText(session)}`
              : stateText(session)
          }
        />
      );
    if (session.state === "working" || session.hold)
      return <Dot look="working" title={stateText(session)} />;
    if (isBack(session))
      return (
        <span
          data-mark="back"
          title="Back from snooze"
          className="text-meta font-medium text-working"
        >
          Back
        </span>
      );
    if (session.unread) return <Dot look="unread" title="New" />;
    if (sidebar) return null;
  }
  return <span className="text-meta text-muted">{rowTime(session, section, now)}</span>;
}
