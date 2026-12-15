import { Clock } from "lucide-react";
import { ArrowDown, ArrowUp, Download, GitBranch, RefreshCw } from "lucide-react";
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { agentRunning } from "../sessions/current";
import type { Session } from "../sessions/model";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { ScrollArea } from "../ui/ScrollArea";
import { ActionButton } from "./ActionButton";
import { CommitBox } from "./CommitBox";
import { FileLists } from "./FileLists";
import { dropFocusRequest, focusPendingRequest, registerFocusTarget } from "./focus";
import { PublishForm } from "./PublishForm";
import { PullRequestSection } from "./PullRequestSection";
import { GitDiff } from "./GitDiff";
import { gitStoreFor } from "./holder";
import {
  branchLine,
  fetchAvailability,
  noticeText,
  notices,
  pullAvailability,
  pushAvailability,
  refreshAvailability,
  upstreamLine,
  type Moment,
  type Notice,
} from "./model";
import { PathText } from "./PathText";
import { useGitConnection, useGitSource, type GitRepository, type GitStatus } from "./source";
import type { GitSnapshot, GitStore } from "./store";

function Header({ repository }: { repository: GitRepository }) {
  const branch = branchLine(repository);
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-1 px-3 pt-2">
      <div className="flex min-w-0 items-center gap-1.5">
        <GitBranch aria-hidden className="size-3.5 shrink-0 text-muted" strokeWidth={1.75} />
        <span className="min-w-0 truncate font-semibold">
          <PathText text={branch.name} />
        </span>
        {branch.note === null ? null : <Badge>{branch.note}</Badge>}
      </div>
      <p className="text-small text-muted">
        <PathText text={upstreamLine(repository)} />
      </p>
    </div>
  );
}

function Actions({
  store,
  snapshot,
  repository,
  moment,
}: {
  store: GitStore;
  snapshot: GitSnapshot;
  repository: GitRepository;
  moment: Moment;
}) {
  const { running } = snapshot;
  return (
    <div className="flex flex-wrap items-center gap-1.5 px-3 pt-2">
      <ActionButton
        label="Fetch"
        tooltip="Fetch from the remote"
        icon={<Download />}
        availability={fetchAvailability(moment)}
        busy={running === "fetch"}
        onClick={() => void store.fetch()}
      />
      <ActionButton
        label="Pull"
        tooltip="Pull from the upstream"
        icon={<ArrowDown />}
        availability={pullAvailability(repository, moment)}
        busy={running === "pull"}
        onClick={() => void store.pull()}
      />
      <ActionButton
        label="Push"
        tooltip="Push to the remote"
        icon={<ArrowUp />}
        availability={pushAvailability(repository, moment)}
        busy={running === "push"}
        onClick={() => void store.push()}
      />
      <ActionButton
        label="Refresh"
        tooltip="Read the status again"
        icon={<RefreshCw />}
        availability={refreshAvailability(moment)}
        onClick={store.refresh}
      />
    </div>
  );
}

function NoticeText({ notice }: { notice: Notice }) {
  return notice.kind === "root" ? (
    <>
      Showing the whole repository at <PathText text={notice.root} />.
    </>
  ) : (
    noticeText(notice)
  );
}

function Notices({ status, running }: { status: GitStatus; running: boolean }) {
  const shown = notices(status, running);
  if (shown.length === 0) return null;
  return (
    <div className="flex flex-col gap-1 px-3 pt-2 text-small text-muted">
      {shown.map((notice) => (
        <p key={notice.kind}>
          <NoticeText notice={notice} />
        </p>
      ))}
    </div>
  );
}

function Message({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "error" }) {
  return (
    <p className={tone === "error" ? "px-3 py-2 text-error" : "px-3 py-2 text-muted"}>{children}</p>
  );
}

function NoticeLine({ snapshot }: { snapshot: GitSnapshot }) {
  return (
    <div aria-live="polite" className="px-3 text-small">
      {snapshot.notice ? (
        <p
          key={snapshot.notice.id}
          className={snapshot.notice.failed ? "pt-2 text-error" : "pt-2 text-primary"}
        >
          {snapshot.notice.text}
        </p>
      ) : null}
    </div>
  );
}

function Loaded({
  store,
  snapshot,
  status,
  moment,
  agent,
  session,
}: {
  store: GitStore;
  snapshot: GitSnapshot;
  status: GitStatus;
  moment: Moment;
  agent: boolean;
  session: Session;
}) {
  const { repository } = status;
  useEffect(() => {
    if (repository && (snapshot.publishFailure || snapshot.notice)) store.acknowledgePublish();
  }, [store, repository, snapshot.publishFailure, snapshot.notice]);
  if (repository === null) return <Message>This folder is not a Git repository.</Message>;
  return (
    <>
      <ScrollArea className={snapshot.form ? "flex-1" : "max-h-[70%] shrink-0"}>
        <Header repository={repository} />
        <PullRequestSection
          session={session}
          store={store}
          snapshot={snapshot}
          repository={repository}
          moment={moment}
        />
        <Actions store={store} snapshot={snapshot} repository={repository} moment={moment} />
        <Notices status={status} running={agent} />
        <NoticeLine snapshot={snapshot} />
        {snapshot.form ? (
          <PublishForm store={store} snapshot={snapshot} repository={repository} moment={moment} />
        ) : (
          <CommitBox store={store} snapshot={snapshot} repository={repository} moment={moment} />
        )}
      </ScrollArea>
      {snapshot.form ? null : (
        <div className="flex min-h-0 flex-1 flex-col ">
          <ScrollArea
            aria-label="Files"
            className={snapshot.chosen ? "max-h-[45%] shrink-0" : "flex-1"}
          >
            <FileLists store={store} snapshot={snapshot} repository={repository} moment={moment} />
          </ScrollArea>
          <GitDiff store={store} snapshot={snapshot} />
        </div>
      )}
    </>
  );
}

function Body({
  store,
  snapshot,
  connected,
  agent,
  session,
}: {
  store: GitStore;
  snapshot: GitSnapshot;
  connected: boolean;
  agent: boolean;
  session: Session;
}) {
  const { status } = snapshot;
  const moment: Moment = {
    connected: connected && status.kind === "shown",
    running: snapshot.running !== null,
  };
  const last =
    status.kind === "shown" ? status.status : status.kind === "failed" ? status.lastShown : null;
  const shown = !connected || snapshot.form || status.kind === "shown" ? last : null;
  return (
    <>
      {connected ? null : (
        <p role="status" className="sr-only">
          Not connected
        </p>
      )}
      {connected && status.kind === "loading" ? (
        <p role="status" className="flex items-center gap-2 px-3 py-2 text-muted">
          <Clock aria-hidden className="size-3.5" />
          <span className="sr-only">Loading the Git status</span>
        </p>
      ) : null}
      {connected && status.kind === "failed" ? (
        <div className="flex flex-col items-start gap-2 px-3 py-2">
          <p className="text-error">{status.failure.message}</p>
          <Button onClick={store.retry}>Try again</Button>
          {shown ? null : <NoticeLine snapshot={snapshot} />}
        </div>
      ) : null}
      {shown ? (
        <Loaded
          session={session}
          store={store}
          snapshot={snapshot}
          status={shown}
          moment={moment}
          agent={agent}
        />
      ) : null}
    </>
  );
}

export function GitView({ session, branch }: { session: Session; branch?: string }) {
  const source = useGitSource();
  useSyncExternalStore(source.subscribeConnection, source.machine, source.machine);
  const store = gitStoreFor(source, session.id, branch);
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const connected = useGitConnection() !== null;
  const agent = agentRunning(session);
  const root = useRef<HTMLDivElement>(null);
  const settled = useRef(false);
  settled.current = snapshot.status.kind !== "loading";
  useEffect(() => store.attach(), [store]);
  useEffect(() => store.observeSession(agent), [store, agent]);
  useEffect(() => {
    const stop = registerFocusTarget("files", () => {
      const element = root.current;
      if (!element || !settled.current) return null;
      return (
        element.querySelector<HTMLElement>('[data-row-key][tabindex="0"]') ??
        element.querySelector<HTMLElement>("[data-row-key]") ??
        element
      );
    });
    return () => {
      stop();
      dropFocusRequest();
    };
  }, []);
  useEffect(focusPendingRequest);
  return (
    <div ref={root} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
      <Body
        session={session}
        store={store}
        snapshot={snapshot}
        connected={connected}
        agent={agent}
      />
    </div>
  );
}
