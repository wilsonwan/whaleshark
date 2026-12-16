import { ConversationSchedules, StartedBySchedule } from "../schedules/Links";
import { Fragment, useEffect, useRef, useState } from "react";
import { WorktreeNotice } from "../worktrees/SessionWorktree";
import { CopyNotice } from "../worktrees/CopyNotice";
import { Composer } from "../composer/Composer";
import { useReadAloud } from "../read-aloud/context";
import { PlayerBar } from "../read-aloud/PlayerBar";
import { useConversationSession } from "../conversation/VoiceConversation";
import { composerColumn } from "../composer/MessageField";
import { AgentLine } from "../agent-line/AgentLine";
import { useListAgentsWhenShown } from "../new-session/agents";
import { visitedProject } from "../new-session/memory";
import { ApprovalsPanel } from "../requests/ApprovalsPanel";
import { arrivalWords } from "../requests/model";
import { useSource, type SessionSource } from "../sessions/data";
import { ConversationProject, OriginLine, useOrigin } from "../sessions/Origin";
import type { Session } from "../sessions/model";
import { Timeline, type TimelineHandle } from "../timeline/Timeline";
import { SubagentsSummary } from "../subagents/SubagentsSummary";

const announcementsKept = 3;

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

function Origin({ session }: { session: Session }) {
  const origin = useOrigin(session.parent ?? session.startedBy);
  if (!origin) return null;
  return (
    <div className={`${composerColumn} py-1`}>
      <OriginLine label={session.parent ? "Subagent of" : "Started by"} origin={origin} />
    </div>
  );
}

function Conversation({ session }: { session: Session }) {
  const conversing = useConversationSession() === session.id;
  const timeline = useRef<TimelineHandle>(null);
  const said = useRequestArrivals(session);
  const source = useSource();
  useListAgentsWhenShown(source, session.id);
  useMarkSeen(source, session);
  useEffect(() => visitedProject(source, session.project), [source, session.project]);
  const readAloud = useReadAloud();
  useEffect(() => () => readAloud?.player.leave(session.id), [readAloud, session.id]);
  return (
    <div data-view="session" className="flex min-h-0 flex-1 flex-col [container-type:size]">
      {session.schedule && <StartedBySchedule id={session.schedule} />}
      <Origin key={`origin-${session.id}`} session={session} />
      <Timeline key={session.id} session={session} handle={timeline} />
      <div className="flex shrink-0 flex-col overflow-hidden [scrollbar-gutter:stable_both-edges]">
        {session.state === "needs-you" ? (
          <div data-column className={`${composerColumn} flex max-h-[50cqh] min-h-0 flex-col pb-2`}>
            <ApprovalsPanel session={session} request={session.request} />
          </div>
        ) : null}
        <div data-column className={`${composerColumn} flex flex-col pb-2`}>
          <Fragment key={session.id}>
            <SubagentsSummary session={session} />
            <WorktreeNotice session={session} />
            <CopyNotice session={session.id} />
            {conversing ? null : <PlayerBar session={session.id} />}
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
