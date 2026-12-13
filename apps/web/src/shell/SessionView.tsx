import { ConversationSchedules, StartedBySchedule } from "../schedules/Links";
import { Fragment, useEffect, useRef, useState } from "react";
import { WorktreeNotice } from "../worktrees/SessionWorktree";
import { CopyNotice } from "../worktrees/CopyNotice";
import { Composer } from "../composer/Composer";
import { composerColumn } from "../composer/MessageField";
import { AgentLine } from "../agent-line/AgentLine";
import { useListAgentsWhenShown } from "../new-session/agents";
import { visitedProject } from "../new-session/memory";
import { ApprovalsPanel } from "../requests/ApprovalsPanel";
import { arrivalWords } from "../requests/model";
import { sessionTitle } from "../sessions/subagents";
import { stateText } from "../sessions/SessionRow";
import { byLastActivity } from "../sessions/model";
import { openSession } from "../sessions/open";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { cut } from "../ui/cut";
import { useSourceState, useSource, type SessionSource } from "../sessions/data";
import { ConversationProject, OriginLine, useOrigin } from "../sessions/Origin";
import type { Session } from "../sessions/model";
import { Timeline, type TimelineHandle } from "../timeline/Timeline";

/** How many announcements the live region keeps, so the same words can be said again. */
const announcementsKept = 3;

/**
  Says when a request arrives for the open session. Opening a session that already has one
  says nothing.
*/
function useRequestArrivals(session: Session) {
  const [said, setSaid] = useState<ReadonlyArray<{ key: number; text: string }>>([]);
  const request = session.state === "needs-you" ? session.request : null;
  const seen = useRef({ session: session.id, request: request?.id ?? null });
  const next = useRef(0);
  useEffect(() => {
    const last = seen.current;
    seen.current = { session: session.id, request: request?.id ?? null };
    if (!request || last.session !== session.id || last.request === request.id) return;
    const text = arrivalWords[request.kind];
    setSaid((list) => [...list, { key: ++next.current, text }].slice(-announcementsKept));
  }, [session.id, request]);
  return said;
}

function useMarkSeen(source: SessionSource, session: Session) {
  const { id, unread } = session;
  const unreadNow = useRef(unread);
  unreadNow.current = unread;
  useEffect(() => {
    const see = () => {
      if (unreadNow.current && document.hasFocus()) void source.markSeen(id);
    };
    window.addEventListener("focus", see);
    const stop = source.subscribeTimeline(id, { item: see, reload: see });
    return () => {
      window.removeEventListener("focus", see);
      stop();
    };
  }, [source, id]);
  useEffect(() => {
    if (unread && document.hasFocus()) void source.markSeen(id);
  }, [source, id, unread]);
}

/**
  The open session: its timeline, the approvals panel while it needs the user, and the
  composer, in one column.
*/
export function SessionView({ session }: { session: Session }) {
  const source = useSource();
  return (
    <ConversationProject.Provider value={session.project}>
      <ConversationSchedules.Provider value={{ machine: session.machine, store: source.schedules }}>
        <Conversation session={session} />
      </ConversationSchedules.Provider>
    </ConversationProject.Provider>
  );
}

function Subagents({ session }: { session: Session }) {
  const source = useSource();
  const state = useSourceState();
  const origin = useOrigin(session.parent ?? session.startedBy);
  const [all, showAll] = useState(false);
  const firstExtra = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (all) firstExtra.current?.focus();
  }, [all]);
  const children = byLastActivity(
    state?.sessions.filter(
      (child) =>
        child.parent === session.id && child.machine === session.machine && child.id !== session.id,
    ) ?? [],
  );
  if (!origin && !children.length) return null;
  return (
    <div className={`${composerColumn} max-h-[25cqh] overflow-auto py-1`}>
      {origin && (
        <OriginLine label={session.parent ? "Subagent of" : "Started by"} origin={origin} />
      )}
      {children.length > 0 && (
        <div
          role="group"
          aria-label="Subagents"
          className="flex flex-wrap items-center gap-1 text-small text-muted"
        >
          <span>Subagents (loaded sessions)</span>
          {children.slice(0, all ? children.length : 8).map((child, index) => (
            <Button
              ref={index === 8 ? firstExtra : null}
              key={child.id}
              className="max-w-full"
              onClick={() => openSession(source, child)}
            >
              <bdi className="truncate">{sessionTitle(child)}</bdi> ·{" "}
              <Revealed text={cut(child.agentName, 100)} /> · {stateText(child)}
              {child.archivedAt !== null && " · Archived"}
            </Button>
          ))}
          {!all && children.length > 8 && (
            <Button onClick={() => showAll(true)}>{children.length - 8} more</Button>
          )}
        </div>
      )}
    </div>
  );
}

function Conversation({ session }: { session: Session }) {
  const timeline = useRef<TimelineHandle>(null);
  const said = useRequestArrivals(session);
  const source = useSource();
  useListAgentsWhenShown(source, session.id);
  useMarkSeen(source, session);
  useEffect(() => visitedProject(source, session.project), [source, session.project]);
  return (
    <div data-view="session" className="flex min-h-0 flex-1 flex-col [container-type:size]">
      {session.schedule && <StartedBySchedule id={session.schedule} />}
      <Subagents key={`family-${session.id}`} session={session} />
      <Timeline key={session.id} session={session} handle={timeline} />
      {/* The timeline keeps room for its scrollbar on both sides; this keeps the same room, so
          the panel and the composer line up with the timeline's column. */}
      <div className="flex shrink-0 flex-col overflow-hidden [scrollbar-gutter:stable_both-edges]">
        {session.state === "needs-you" ? (
          <div data-column className={`${composerColumn} flex max-h-[50cqh] min-h-0 flex-col pb-2`}>
            <ApprovalsPanel session={session} request={session.request} />
          </div>
        ) : null}
        <div data-column className={`${composerColumn} pb-4`}>
          <Fragment key={session.id}>
            <WorktreeNotice session={session} />
            <CopyNotice session={session.id} />
            <Composer session={session} onSent={() => timeline.current?.followEnd()} />
            <AgentLine session={session} />
          </Fragment>
        </div>
      </div>
      <div aria-live="polite" className="sr-only">
        {said.map((entry) => (
          <p key={entry.key}>{entry.text}</p>
        ))}
      </div>
    </div>
  );
}
