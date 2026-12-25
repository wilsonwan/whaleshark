import { BackgroundPill } from "../background";
import { ConversationSchedules } from "../schedules";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { WorktreeNotice } from "../worktrees/SessionWorktree";
import { CopyNotice } from "../worktrees/CopyNotice";
import { Composer, composerColumn } from "../composer";
import { DevicesSession } from "../devices";
import { useReadAloud, PlayerBar } from "../read-aloud";
import { useConversationSession } from "../conversation";
import { useListAgentsWhenShown } from "../new-session/agents";
import { visitedProject } from "../new-session/memory";
import { arrivalWords, NextPill } from "../requests";
import { useSource, type SessionSource, ConversationProject, type Session } from "../sessions";
import { Timeline, type TimelineHandle } from "../timeline/Timeline";
import { SummaryPage } from "../session-summary";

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
  const { machine, id } = session;
  const devicesSession = useMemo(() => ({ machine, id }), [machine, id]);
  return (
    <ConversationProject.Provider value={session.project}>
      <DevicesSession.Provider value={devicesSession}>
        <ConversationSchedules.Provider
          value={{ machine: session.machine, store: source.schedules }}
        >
          <Conversation session={session} />
        </ConversationSchedules.Provider>
      </DevicesSession.Provider>
    </ConversationProject.Provider>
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
    <SummaryPage session={session}>
      <>
        <Timeline
          key={session.id}
          session={session}
          handle={timeline}
          beside={<BackgroundPill session={session} />}
        />
        <div className="flex shrink-0 flex-col overflow-hidden [scrollbar-gutter:stable_both-edges]">
          <div data-column className={`${composerColumn} flex flex-col pb-2`}>
            <NextPill session={session} />
            <Fragment key={session.id}>
              <Composer session={session} onSent={() => timeline.current?.followEnd()}>
                <WorktreeNotice session={session} />
                <CopyNotice session={session.id} />
                {conversing ? null : <PlayerBar session={session.id} />}
              </Composer>
            </Fragment>
          </div>
        </div>
        <div aria-live="polite" className="sr-only">
          {said.map((entry) => (
            <p key={entry.key}>{entry.text}</p>
          ))}
        </div>
      </>
    </SummaryPage>
  );
}
