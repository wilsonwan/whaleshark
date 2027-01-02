import { AnswerLinks } from "./AnswerLinks";
import { sight, useVisibleSession } from "../notifications";
import { ProjectLinkContext } from "../markdown";
import { ProjectLink, UsageRing, useThreadsToName } from "../missions";
import { RunningToolsOf } from "../sessions";
import { MoveStatus } from "../session-move";
import { folderAgentsFeature } from "@whaleshark/protocol";
import { FolderDialog, showProject } from "../projects";
import { ConversationSchedules } from "../schedules";
import { Fragment, memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { WorktreeNotice } from "../worktrees/SessionWorktree";
import { CopyNotice } from "../worktrees/CopyNotice";
import { Composer, composerColumn } from "../composer";
import { DevicesSession } from "../devices";
import { FolderAsks, PausedBar, SessionPauseLock, ThreadBar, useProjectFolder } from "../missions";
import { useReadAloud, PlayerBar } from "../read-aloud";
import { useConversationSession } from "../conversation";
import { useListAgentsWhenShown } from "../new-session/agents";
import { visitedProject } from "../new-session/memory";
import { VisualsInProject } from "../pages";
import { arrivalWords, NextPill, useBoxAnswer } from "../requests";
import {
  ConversationProject,
  ConversationSession,
  hasFeature,
  useConnection,
  useFromSource,
  noteConversationUsed,
  type Session,
  useDrawnConversation,
  useIsTaken,
  useSource,
} from "../sessions";
import { showTask } from "../subagents";
import { SubagentOpenContext, Timeline, type TimelineHandle } from "../timeline/Timeline";
import { SummaryPage } from "../session-summary";
import { useAnswerLock } from "../ui/AnswerLock";
import { ConversationDrop, DropRefusal } from "./ConversationDrop";
import { PageHeader } from "./PageHeader";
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
  /** What it is shown as: a page of its own, or on that of a project its chat or an open thread. */
  as?: "page" | "chat" | "thread";
  inPlaceOfComposer?: ReactNode;
}

/**
 * The conversation of a session. Several may be on one page, each of another session. While a
 * window over the page has it, its place stays empty.
 */
export const SessionView = memo(function SessionView(props: SessionViewProps) {
  return useIsTaken(props.session.id) ? <EmptyPlace /> : <SessionHere {...props} />;
});

const EmptyPlace = () => (
  <>
    <PageHeader menu={<></>} />
    <div className="min-h-0 min-w-0 flex-1" />
  </>
);

function SessionHere({ session, visible, as = "page", inPlaceOfComposer }: SessionViewProps) {
  const source = useSource();
  const { machine, id } = session;
  const key = source.forMachine ? id : machine + "/" + id;
  useVisibleSession(visible ? key : undefined);
  useDrawnConversation({ session: id, visible, coordinates: as === "chat" });
  const use = () => noteConversationUsed(id);
  const devicesSession = useMemo(() => ({ machine, id }), [machine, id]);
  const conversation = (
    <ProjectLinkContext.Provider value={ProjectLink}>
      <Conversation
        session={session}
        as={as}
        visible={visible}
        inPlaceOfComposer={inPlaceOfComposer}
      />
    </ProjectLinkContext.Provider>
  );
  return (
    <ConversationProject.Provider value={session.project}>
      <DevicesSession.Provider value={devicesSession}>
        <ConversationSchedules.Provider
          value={{ machine: session.machine, store: source.schedules }}
        >
          <RunningToolsOf key={id} session={id}>
            <ConversationSession.Provider value={id}>
              <ToolsPaneBeside.Provider value={as === "page"}>
                <SessionPauseLock session={session}>
                  <ConversationDrop
                    session={session}
                    hasBox={!inPlaceOfComposer}
                    onFocusCapture={use}
                    onPointerDownCapture={use}
                  >
                    {as === "page" ? (
                      conversation
                    ) : (
                      <VisualsInProject session={session} visible={visible}>
                        {conversation}
                      </VisualsInProject>
                    )}
                  </ConversationDrop>
                </SessionPauseLock>
              </ToolsPaneBeside.Provider>
            </ConversationSession.Provider>
          </RunningToolsOf>
        </ConversationSchedules.Provider>
      </DevicesSession.Provider>
    </ConversationProject.Provider>
  );
}

const boxWords = {
  page: {},
  chat: { placeholder: "Message the coordinator" },
  thread: { name: "Reply in the thread", placeholder: "Reply in the thread" },
};

function ChatPage({ children }: { session: Session; children: ReactNode }) {
  return (
    <div data-view="session" className="flex min-h-0 min-w-0 flex-1 flex-col [container-type:size]">
      {children}
    </div>
  );
}

function Conversation({
  session,
  as,
  visible,
  inPlaceOfComposer: given,
}: Required<Omit<SessionViewProps, "inPlaceOfComposer">> &
  Pick<SessionViewProps, "inPlaceOfComposer">) {
  const isLocked = useAnswerLock() !== null;
  const inPlaceOfComposer = given ?? (isLocked && <PausedBar session={session.id} />);
  const conversing = useConversationSession() === session.id;
  const timeline = useRef<TimelineHandle>(null);
  const [stoppedEnd, setStoppedEnd] = useState<string>();
  const said = useRequestArrivals(session);
  const source = useSource();
  useListAgentsWhenShown(source, session.id);
  useEffect(() => visitedProject(source, session.project), [source, session.project]);
  const readAloud = useReadAloud();
  useEffect(() => () => readAloud?.player.leave(session.id), [readAloud, session.id]);
  const threads = useThreadsToName(session);
  const answer = useBoxAnswer(session);
  const folder = useProjectFolder(session);
  const supportsFolderAgents = hasFeature(useConnection(), folderAgentsFeature);
  const agentOff = useFromSource((state) => {
    const project = state?.projects.find((row) => row.id === session.project);
    return (
      supportsFolderAgents &&
      project &&
      !project.withoutFolder &&
      project.agentOverrides?.[session.agent] === false
    );
  });
  const isChat = as === "chat";
  const Page = isChat ? ChatPage : SummaryPage;
  return (
    <Page session={session}>
      <>
        <AnswerLinks key={session.id} session={session} visible={visible}>
          <SubagentOpenContext.Provider value={showTask}>
            <Timeline
              key={session.id}
              session={session}
              handle={timeline}
              onStoppedChange={setStoppedEnd}
              foldsEarlier={isChat}
              keepsPlace={as !== "page"}
              visible={visible}
              {...(as === "thread" &&
                session.state === "working" && { emptyText: "Getting the thread ready…" })}
            />
          </SubagentOpenContext.Provider>
        </AnswerLinks>
        <div
          data-message-box=""
          className="flex max-h-(--composer-height) [--composer-height:45cqh] has-[[data-folder-card]]:max-h-[80cqh] shrink-0 flex-col-reverse overflow-y-auto [scrollbar-gutter:stable_both-edges]"
        >
          <div data-column className={`${composerColumn} flex flex-col pb-2`}>
            <NextPill session={session} sight={sight} />
            {inPlaceOfComposer ? (
              <>
                {conversing ? null : <PlayerBar session={session.id} />}
                <DropRefusal />
                {isLocked && <FolderAsks session={session} visible={visible} />}
                {inPlaceOfComposer}
              </>
            ) : (
              <Fragment key={session.id}>
                <MoveStatus session={session}>
                  {(dismiss) => (
                    <Composer
                      session={session}
                      {...boxWords[as]}
                      threads={threads}
                      usageRing={as !== "page" && <UsageRing session={session} />}
                      answer={answer}
                      timeline={timeline}
                      stoppedEnd={stoppedEnd}
                      FolderDialog={FolderDialog}
                      chooseFolderAgents={
                        agentOff ? () => showProject(session.project, session.agent) : undefined
                      }
                      addsAlso={folder.item}
                      onSent={() => {
                        dismiss();
                        timeline.current?.followEnd();
                      }}
                    >
                      <WorktreeNotice session={session} />
                      <CopyNotice session={session.id} />
                      {conversing ? null : <PlayerBar session={session.id} />}
                      <ThreadBar session={session} as={as} />
                      <FolderAsks session={session} visible={visible} />
                      {folder.layers}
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
