import { useVisibleSession } from "../notifications";
import { QuickReplies } from "../sessions";
import { MoveStatus } from "../session-move";
import { ConversationSchedules } from "../schedules";
import { Fragment, memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { WorktreeNotice } from "../worktrees/SessionWorktree";
import { CopyNotice } from "../worktrees/CopyNotice";
import { Composer, composerColumn } from "../composer";
import { DevicesSession } from "../devices";
import { useReadAloud, PlayerBar } from "../read-aloud";
import { useConversationSession } from "../conversation";
import { useListAgentsWhenShown } from "../new-session/agents";
import { visitedProject } from "../new-session/memory";
import { arrivalWords, NextPill } from "../requests";
import {
  ConversationProject,
  ConversationSession,
  noteConversationUsed,
  type Session,
  useDrawnConversation,
  useSource,
} from "../sessions";
import { Timeline, type TimelineHandle } from "../timeline/Timeline";
import { SummaryPage } from "../session-summary";
import { ToolsPaneBeside } from "./tools-tab";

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

interface SessionViewProps {
  session: Session;
  visible: boolean;
  /** Whether it is the chat with the coordinator of a project. */
  coordinates?: boolean;
  inPlaceOfComposer?: ReactNode;
}

/** The conversation of a session. Several may be on one page, each of another session. */
export const SessionView = memo(function SessionView({
  session,
  visible,
  coordinates = false,
  inPlaceOfComposer,
}: SessionViewProps) {
  const source = useSource();
  const { machine, id } = session;
  const key = source.forMachine ? id : machine + "/" + id;
  useVisibleSession(visible ? key : undefined);
  useDrawnConversation({ session: id, visible, coordinates });
  const use = () => noteConversationUsed(id);
  const devicesSession = useMemo(() => ({ machine, id }), [machine, id]);
  return (
    <ConversationProject.Provider value={session.project}>
      <DevicesSession.Provider value={devicesSession}>
        <ConversationSchedules.Provider
          value={{ machine: session.machine, store: source.schedules }}
        >
          <QuickReplies key={id} session={id}>
            <ConversationSession.Provider value={id}>
              <ToolsPaneBeside.Provider value={!coordinates}>
                <div
                  data-conversation={id}
                  className="contents"
                  onFocusCapture={use}
                  onPointerDownCapture={use}
                >
                  <Conversation
                    session={session}
                    coordinates={coordinates}
                    visible={visible}
                    inPlaceOfComposer={inPlaceOfComposer}
                  />
                </div>
              </ToolsPaneBeside.Provider>
            </ConversationSession.Provider>
          </QuickReplies>
        </ConversationSchedules.Provider>
      </DevicesSession.Provider>
    </ConversationProject.Provider>
  );
});

function ChatPage({ children }: { session: Session; children: ReactNode }) {
  return (
    <div data-view="session" className="flex min-h-0 min-w-0 flex-1 flex-col [container-type:size]">
      {children}
    </div>
  );
}

function Conversation({
  session,
  coordinates,
  visible,
  inPlaceOfComposer,
}: Required<Omit<SessionViewProps, "inPlaceOfComposer">> &
  Pick<SessionViewProps, "inPlaceOfComposer">) {
  const conversing = useConversationSession() === session.id;
  const timeline = useRef<TimelineHandle>(null);
  const said = useRequestArrivals(session);
  const source = useSource();
  useListAgentsWhenShown(source, session.id);
  useEffect(() => visitedProject(source, session.project), [source, session.project]);
  const readAloud = useReadAloud();
  useEffect(() => () => readAloud?.player.leave(session.id), [readAloud, session.id]);
  const Page = coordinates ? ChatPage : SummaryPage;
  return (
    <Page session={session}>
      <>
        <Timeline
          key={session.id}
          session={session}
          handle={timeline}
          foldsEarlier={coordinates}
          keepsPlace={coordinates}
          visible={visible}
        />
        <div className="flex max-h-(--composer-height) [--composer-height:45cqh] shrink-0 flex-col-reverse overflow-y-auto [scrollbar-gutter:stable_both-edges]">
          <div data-column className={`${composerColumn} flex flex-col pb-2`}>
            <NextPill session={session} />
            {inPlaceOfComposer ? (
              <>
                {conversing ? null : <PlayerBar session={session.id} />}
                {inPlaceOfComposer}
              </>
            ) : (
              <Fragment key={session.id}>
                <MoveStatus session={session}>
                  {(dismiss) => (
                    <Composer
                      session={session}
                      to={coordinates ? "the coordinator" : undefined}
                      onSent={() => {
                        dismiss();
                        timeline.current?.followEnd();
                      }}
                    >
                      <WorktreeNotice session={session} />
                      <CopyNotice session={session.id} />
                      {conversing ? null : <PlayerBar session={session.id} />}
                    </Composer>
                  )}
                </MoveStatus>
              </Fragment>
            )}
          </div>
        </div>
        <div aria-live="polite" className="sr-only">
          {said.map((entry) => (
            <p key={entry.key}>{entry.text}</p>
          ))}
        </div>
      </>
    </Page>
  );
}
