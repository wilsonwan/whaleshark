import { ArrowDown, ArrowUp, Clock, Download, GitBranch, RefreshCw } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { agentRunning } from "../sessions/current";
import type { RelocateFolder as FolderRecovery } from "../projects";
import type { Session } from "../sessions";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { ScrollArea } from "../ui/ScrollArea";
import { BranchSearch } from "./BranchSearch";
import { plainText } from "./paths";
import { ActionButton } from "./ActionButton";
import { PutOnGitHub } from "./PutOnGitHub";
import { CommitBox } from "./CommitBox";
import { FileLists } from "./FileLists";
import { dropFocusRequest, focusPendingRequest, registerFocusTarget } from "./focus";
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
import {
  useGitConnection,
  useGitSource,
  type BranchChoice,
  type BranchTarget,
  type GitRepository,
  type GitStatus,
} from "./source";
import type { GitSnapshot, GitStore } from "./store";
import { UpdateAfter } from "../connection";

function SwitchBranch({
  store,
  repository,
  disabled,
}: {
  store: GitStore;
  repository: GitRepository;
  disabled: boolean;
}) {
  const source = useGitSource();
  const [open, setOpen] = useState(false);
  const [choices, setChoices] = useState<BranchChoice[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    let active = true;
    void store.branches().then((result) => {
      if (!active) return;
      if (result.ok) setChoices(result.value.branches);
      else setFailure(result.failure.message);
    });
    return () => {
      active = false;
    };
  }, [open, store]);
  const items = (choices ?? []).map(({ name, remote, inUse }, index) => {
    const label = remote ? remote + "/" + name : name;
    return {
      label,
      value: String(index),
      accessibleName: plainText(label),
      group: remote ? "Remote branches" : "Local branches",
      disabled: disabled || inUse || (!remote && name === repository.branch),
      note: inUse ? "In another worktree" : undefined,
    };
  });
  async function choose(choice: BranchTarget | undefined) {
    if (!choice || disabled) return;
    setFailure(null);
    const result = await store.switchBranch(choice);
    if (result?.ok) setOpen(false);
    else if (result) setFailure(result.failure.message);
  }
  return (
    <BranchSearch
      items={items}
      current={repository.branch}
      selected=""
      disabled={!open && disabled}
      switching={{
        label: branchLine(repository).name,
        canCreate: choices !== null && source.canCreateBranch(),
        disabled,
        create: (name) => void choose({ create: name }),
        open,
        loading: !choices && !failure,
        toggle: (next) => {
          setFailure(null);
          setChoices(null);
          setOpen(next);
        },
      }}
      choose={(key) => void choose(choices?.[Number(key)])}
      notice={
        failure && (
          <p
            role="alert"
            className="max-h-36 overflow-auto px-3 py-2 whitespace-pre-wrap break-words text-error"
          >
            {failure.split("\n").map(plainText).join("\n")}
          </p>
        )
      }
    />
  );
}

function Header({
  repository,
  store,
  disabled,
}: {
  repository: GitRepository;
  store: GitStore;
  disabled: boolean;
}) {
  const source = useGitSource();
  const connection = useGitConnection();
  const branch = branchLine(repository);
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-1 px-3 pt-2">
      <div className="flex min-w-0 items-center gap-1.5">
        {source.canSwitch() ? (
          <SwitchBranch
            key={connection}
            repository={repository}
            store={store}
            disabled={disabled || repository.operation !== null}
          />
        ) : (
          <>
            <GitBranch aria-hidden className="size-3.5 shrink-0 text-muted" strokeWidth={1.75} />
            <span className="min-w-0 truncate font-semibold">
              <PathText text={branch.name} />
            </span>
          </>
        )}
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
  const stop = moment.connected && !snapshot.stop?.primary ? snapshot.stop?.press : null;
  const create = store.offersGitHub(repository);
  return (
    <div className="flex flex-wrap items-center gap-1.5 px-3 pt-2">
      <ActionButton
        label="Fetch"
        tooltip="Fetch from the remote"
        icon={<Download />}
        availability={fetchAvailability(moment)}
        busy={running === "fetch"}
        stop={stop}
        onClick={() => void store.fetch()}
      />
      <ActionButton
        label="Pull"
        tooltip="Pull from the upstream"
        icon={<ArrowDown />}
        availability={pullAvailability(repository, moment)}
        busy={running === "pull"}
        stop={stop}
        onClick={() => void store.pull()}
      />
      <ActionButton
        label={create ? "Put on GitHub" : "Push"}
        tooltip={create ? "Create a repository and push this branch" : "Push to the remote"}
        icon={<ArrowUp />}
        availability={
          create && !repository.head
            ? { enabled: false, reason: "Make a commit first" }
            : pushAvailability(repository, moment)
        }
        busy={running === "push"}
        stop={stop}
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

export function NoticeLine({ snapshot }: { snapshot: GitSnapshot }) {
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

export function useAcknowledgedPublish(store: GitStore, snapshot: GitSnapshot, shown: boolean) {
  useEffect(() => {
    if (shown && (snapshot.publishFailure || snapshot.notice)) store.acknowledgePublish();
  }, [store, shown, snapshot.publishFailure, snapshot.notice]);
}

function Loaded({
  store,
  snapshot,
  status,
  moment,
  agent,
}: {
  store: GitStore;
  snapshot: GitSnapshot;
  status: GitStatus;
  moment: Moment;
  agent: boolean;
}) {
  const { repository } = status;
  useAcknowledgedPublish(store, snapshot, !!repository);
  if (repository === null) return <Message>This folder is not a Git repository.</Message>;
  return (
    <>
      <ShareOfPane className="max-h-[70%] shrink-0">
        <ScrollArea className="min-h-0 flex-auto">
          <Header
            store={store}
            repository={repository}
            disabled={agent || moment.running || !moment.connected}
          />
          {snapshot.creating ? (
            <PutOnGitHub
              store={store}
              repository={repository}
              moment={moment}
              snapshot={snapshot}
            />
          ) : (
            <>
              <Actions store={store} snapshot={snapshot} repository={repository} moment={moment} />
              <Notices status={status} running={agent} />
              <NoticeLine snapshot={snapshot} />
              <CommitBox
                store={store}
                snapshot={snapshot}
                repository={repository}
                moment={moment}
              />
            </>
          )}
        </ScrollArea>
      </ShareOfPane>
      <div className="flex min-h-0 flex-1 flex-col ">
        <ShareOfPane className={snapshot.chosen ? "max-h-[45%] shrink-0" : "flex-1"}>
          <ScrollArea aria-label="Files" className="min-h-0 flex-auto">
            <FileLists store={store} snapshot={snapshot} repository={repository} moment={moment} />
          </ScrollArea>
        </ShareOfPane>
        <GitDiff store={store} snapshot={snapshot} />
      </div>
    </>
  );
}

function ShareOfPane({ className, children }: { className: string; children: ReactNode }) {
  return <div className={"flex min-h-0 flex-col " + className}>{children}</div>;
}

function Body({
  store,
  snapshot,
  connected,
  agent,
}: {
  store: GitStore;
  snapshot: GitSnapshot;
  connected: boolean;
  agent: boolean;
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
      {connected && snapshot.stop && (status.kind !== "shown" || !shown?.repository) ? (
        <div className="px-3 pt-2">
          <Button onClick={snapshot.stop.press}>Stop</Button>
        </div>
      ) : null}
      {connected && status.kind === "loading" ? (
        <p role="status" className="flex items-center gap-2 px-3 py-2 text-muted">
          <Clock aria-hidden className="size-3.5" />
          <span className="sr-only">Loading the Git status</span>
        </p>
      ) : null}
      {connected && status.kind === "failed" ? (
        <div className="flex flex-col items-start gap-2 px-3 py-2">
          <p className="text-error">{status.failure.message}</p>
          <UpdateAfter failure={status.failure} updated={store.retry} />
          <Button onClick={store.retry}>Try again</Button>
          {shown ? null : <NoticeLine snapshot={snapshot} />}
        </div>
      ) : null}
      {shown ? (
        <Loaded store={store} snapshot={snapshot} status={shown} moment={moment} agent={agent} />
      ) : null}
    </>
  );
}

export function GitView({
  session,
  branch,
  RelocateFolder,
}: {
  session: Session;
  branch?: string;
  RelocateFolder: typeof FolderRecovery;
}) {
  const source = useGitSource();
  useSyncExternalStore(source.subscribeConnection, source.machine, source.machine);
  const store = gitStoreFor(source, session.id, branch);
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const connected = useGitConnection() !== null;
  const agent = agentRunning(session);
  const root = useRef<HTMLDivElement>(null);
  const settled = useRef(false);
  settled.current = snapshot.status.kind !== "loading";
  useLayoutEffect(() => store.attach(), [store]);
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
        key={session.id}
        store={store}
        snapshot={snapshot}
        connected={connected}
        agent={agent}
      />
      <RelocateFolder
        key={`relocate-${session.id}`}
        project={session.project}
        missing={
          snapshot.status.kind === "failed" &&
          snapshot.status.failure.code === "not_found" &&
          !session.worktree
        }
        refresh={store.retry}
      />
    </div>
  );
}
