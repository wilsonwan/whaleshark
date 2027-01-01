import { conversationGitLink } from "@whaleshark/protocol";
import { rememberIssue, ok, agoText, useSourceState, type Outcome } from "../sessions";
import { Writes } from "./Writes";
import { confirmSeen, isConfirmedSeen, rememberSeen } from "./seen";
import { createdNotices } from "./work";
import { verifyItem, type Verify } from "./identity";
import type { ForgeIssue, ForgePullRequest, ForgeRun } from "@whaleshark/protocol";
import {
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { githubAddress } from "../git/publish";
import { showView } from "../history/history";
import { Markdown } from "../markdown";
import { Button } from "../ui/Button";
import { useListBeside } from "../ui/ListDetail";
import { Revealed } from "../ui/Revealed";
import { reuseAnswersMs, useForgeChanges } from "./all-reads";
import { pullKey } from "./closing";
import { registerActions, repositoryKey, sameItem, showListOf, type ForgeView } from "./navigation";
import { ForgeContext, ForgeListContext, useForge, useRead } from "./reads";
import { date, SessionsOn } from "./Rows";
import { IconButton } from "../ui/IconButton";
import { ArrowLeft, Plus } from "lucide-react";
import { DetailSection, ItemColumns } from "../ui/ItemColumns";
import { ItemEdits, ItemSlots, ItemTabs, MoreActions, Slot } from "./ItemFrame";
import {
  ClosingDetails,
  PeopleDetails,
  PullChain,
  RelatedRow,
  StateWord,
  useWho,
} from "./ItemDetails";
import { useProposal } from "./Start";
import { Activity, Conversation } from "./Comments";
import { PullRequest } from "./PullRequest";
import { Run } from "./Run";
import type { Reply } from "./source";

type Detail = ForgeIssue | ForgePullRequest | ForgeRun;
interface Read {
  source: Reply<"issue" | "pullRequest" | "run">;
  row: Detail;
  repository: string;
}

let pendingPreview:
  | {
      view: ForgeView;
      request: Promise<Outcome<Read["source"]>>;
      refresh: boolean;
    }
  | undefined;
let previewed: (Read & { view: ForgeView; at: number }) | undefined;

export function refreshDetails(items: readonly ForgeView[]) {
  previewed = undefined;
  if (pendingPreview) pendingPreview.refresh = true;
  const remaining = [...items];
  return (item: ForgeView) => {
    const index = remaining.findIndex((each) => sameItem(each, item));
    if (index < 0) return false;
    remaining.splice(index, 1);
    return true;
  };
}

/** What was read of an item while it stood beside the list, for its page once it is opened. */
function takePreviewed(view: ForgeView) {
  const taken = previewed;
  previewed = undefined;
  return taken && sameItem(taken.view, view) && Date.now() - taken.at < reuseAnswersMs
    ? taken
    : undefined;
}

export type WatchLinks = Pick<ForgePullRequest, "sessions" | "number" | "state"> &
  Pick<Reply<"pullRequest">, "repository">;
export function Item({
  remember,
  extras,
  onShown,
  onRefresh,
}: {
  remember: (links?: WatchLinks) => void;
  extras?: ReactNode;
  onShown?: (shown: boolean) => void;
  onRefresh?: () => void;
}) {
  const access = useForge();
  const besideList = useListBeside();
  const { forge, view, redirect, scoped } = access;
  const backShown = !scoped && !besideList;
  const [detail, setDetail] = useState<(Read & { revision: number; verify: Verify }) | undefined>(
    () => {
      const taken = access.preview || scoped || view.answerUrl ? undefined : takePreviewed(view);
      if (!taken) return;
      const { source, row, repository } = taken;
      return { source, row, repository, revision: 1, verify: verifyItem(forge, source) };
    },
  );
  const savePreview = useEffectEvent((read: Read) => {
    previewed = { ...read, view, at: Date.now() };
  });
  useEffect(() => {
    if (access.preview && detail) savePreview(detail);
  }, [access.preview, detail]);
  const expectedRepository = useRef(view.repository);
  const [job, selectJob] = useState(view.job);
  const [mismatch, setMismatch] = useState(false);
  const load = useRead();
  const proposal = useProposal(
    detail?.verify,
    detail?.source.repository,
    detail && "threads" in detail.row ? detail.row : undefined,
  );
  const number = Number(view.item);
  const row = detail?.row;
  const shown = !!row;
  useEffect(() => {
    onShown?.(shown);
    return () => onShown?.(false);
  }, [onShown, shown]);
  const pull = row && "threads" in row ? row : undefined;
  const marked = useRef("");
  const [used, setUsed] = useState(!access.preview);
  const use = used ? undefined : () => setUsed(true);
  const markSeen = useEffectEvent(() => {
    if (!pull || !document.hasFocus() || !used) return;
    const at = pull.number + "@" + pull.updatedAt;
    if (marked.current === at || isConfirmedSeen(pull, view, pull.updatedAt)) return;
    marked.current = at;
    rememberSeen(pull, view.project, pull.updatedAt);
    const forget = () => {
      if (marked.current === at) marked.current = "";
    };
    forge.markSeen({ number: pull.number, updatedAt: pull.updatedAt }).then((outcome) => {
      if (outcome.ok) confirmSeen(pull, view, pull.updatedAt);
      else forget();
    }, forget);
  });
  const seenNumber = pull?.number;
  const seenAt = pull?.updatedAt;
  useEffect(() => {
    if (seenNumber === undefined || seenAt === undefined) return;
    markSeen();
    const see = () => markSeen();
    window.addEventListener("focus", see);
    return () => window.removeEventListener("focus", see);
  }, [seenNumber, seenAt, used]);
  const { onRead } = access;
  useEffect(() => {
    if (detail) onRead?.({ repository: detail.repository, row: detail.row });
  }, [detail, onRead]);
  useLayoutEffect(() => {
    if (row && "stateReason" in row) rememberIssue(view.project, row);
  }, [row, view.project]);
  useLayoutEffect(() => {
    if (!detail || !("threads" in detail.row)) return remember();
    const { sessions, number, state } = detail.row;
    remember({
      sessions: sessions.slice(0, 10),
      number,
      state,
      repository: detail.source.repository,
    });
  }, [detail, remember]);
  function read(refresh = false) {
    if (load.pending()) return;
    const pull = view.tab === "pullRequests";
    function request(force: boolean) {
      const options = force ? { refresh: true } : {};
      return view.tab === "runs"
        ? forge.run({ run: view.item!, ...options })
        : pull
          ? forge.pullRequest({ number, ...options })
          : forge.issue({ number, ...options });
    }
    load.read<Reply<"issue" | "pullRequest" | "run">>(
      async (_, active) => {
        const pending =
          !view.answerUrl &&
          !scoped &&
          !access.preview &&
          pendingPreview &&
          sameItem(pendingPreview.view, view)
            ? pendingPreview
            : { view, request: request(refresh), refresh: false };
        if (access.preview) pendingPreview = pending;
        let result = await pending.request;
        while (pending.refresh && active()) {
          pending.refresh = false;
          pending.request = request(true);
          result = await pending.request;
        }
        if (pendingPreview === pending) pendingPreview = undefined;
        return result;
      },
      (result) => {
        const next =
          "run" in result ? result.run : "issue" in result ? result.issue : result.pullRequest;
        const repository = repositoryKey(result.repository);
        const expected = expectedRepository.current;
        const { origin } = view;
        const matches = "jobs" in next ? next.id === view.item : next.number === number;
        if (
          !matches ||
          (expected && expected !== repository) ||
          (origin &&
            !(
              "sessions" in next &&
              (next.sessions.includes(origin.session) ||
                origin.url?.toLowerCase() === `https://github.com/${repository}/pull/${number}`)
            ))
        ) {
          setDetail(undefined);
          setMismatch(true);
          return;
        }
        expectedRepository.current = repository;
        setMismatch(false);
        setDetail({
          source: result,
          verify: verifyItem(forge, result),
          row: next,
          revision: (detail?.revision ?? 0) + 1,
          repository,
        });
      },
      (failure) => {
        if (view.answerUrl) return false;
        if (view.origin && failure.code === "not_found") {
          setDetail(undefined);
          setMismatch(true);
          return false;
        }
        if (
          createdNotices.has(view) ||
          view.redirected ||
          view.tab === "runs" ||
          failure.code !== "not_found" ||
          failure.message !== `#${number} is ${pull ? "an issue" : "a pull request"}.`
        )
          return false;
        redirect({ ...view, tab: pull ? "issues" : "pullRequests", redirected: true });
        return true;
      },
    );
  }
  const refresh = () => read(true);
  useForgeChanges(({ pulls }) => {
    if (!pull || !detail || !pulls.has(pullKey(detail.repository, pull.number))) return;
    load.cancel();
    refresh();
  });
  const url = githubAddress(row?.url);
  const startable = row && !("jobs" in row);
  const issue = row && "stateReason" in row;
  const list = useContext(ForgeListContext);
  const previewRefresh = access.preview ? list?.takeRefresh : undefined;
  const loadItem = useEffectEvent(() => {
    const refresh = !scoped && list?.takeRefresh?.(view);
    if (refresh || !detail) read(refresh);
  });
  useLayoutEffect(() => {
    loadItem();
  }, [previewRefresh]);
  useLayoutEffect(() =>
    scoped
      ? undefined
      : registerActions("item", {
          refresh,
          external: url ? () => window.open(url, "_blank", "noopener,noreferrer") : undefined,
          start: startable ? proposal.start : undefined,
          search:
            job && row
              ? () => document.querySelector<HTMLInputElement>("[data-forge-log] input")
              : undefined,
        }),
  );
  const linked = detail && row && (
    <SessionsOn
      row={row}
      target={
        !scoped && "threads" in row
          ? {
              forge: true,
              identity: forge,
              verify: async (id) => {
                const result = await forge.pullRequest({ number, refresh: true });
                if (!result.ok) return result;
                const { pullRequest: pull, repository } = result.value;
                return ok(
                  repositoryKey(repository) === detail.repository &&
                    pull.number === row.number &&
                    (pull.state === "open" || pull.state === "draft") &&
                    pull.sessions.slice(0, 10).includes(id),
                );
              },
              repository: detail.source.repository,
              number: row.number,
              state: row.state,
              refresh,
              current: access.current,
              reading: load.pending,
            }
          : undefined
      }
    />
  );
  const [primary, setPrimary] = useState<HTMLElement | null>(null);
  const [more, setMore] = useState<HTMLElement | null>(null);
  const [meta, setMeta] = useState<HTMLElement | null>(null);
  const [comment, setComment] = useState<HTMLElement | null>(null);
  const [claimed, setClaimed] = useState(0);
  const claimPrimary = useCallback(
    (claim: boolean) => setClaimed((count) => count + (claim ? 1 : -1)),
    [],
  );
  const slots = useMemo(
    () => ({ primary, more, meta, comment, setComment, claimPrimary }),
    [primary, more, meta, comment, claimPrimary],
  );
  return (
    <div
      className="@container mx-auto flex w-full max-w-245 grow flex-col gap-3"
      onPointerDownCapture={use}
      onKeyDownCapture={use}
    >
      <header className="flex flex-col gap-1">
        <div className="flex flex-wrap items-start gap-x-2 gap-y-2">
          {backShown && (
            <IconButton
              label="Show list"
              tooltip="Back to the list"
              icon={<ArrowLeft />}
              className="mt-0.5"
              onClick={() => showListOf(view)}
            />
          )}
          <div className="min-w-0 flex-1 basis-0">
            <h2
              data-focus=""
              tabIndex={-1}
              className="w-fit max-w-full text-title font-semibold @lg:text-heading"
            >
              {row ? (
                <Revealed controls text={row.title} />
              ) : view.answerUrl ? (
                "Pull request #" + view.item
              ) : load.busy ? (
                "Loading…"
              ) : (
                "Item unavailable"
              )}
            </h2>
            <div ref={setMeta} />
          </div>
          <div className="flex basis-full flex-wrap items-center gap-2 @lg:ml-auto @lg:shrink-0 @lg:basis-auto">
            {startable && proposal.controls(!!issue && claimed === 0)}
            <span ref={setPrimary} className="contents" />
            <MoreActions register={setMore}>
              <div className="flex flex-col">
                {url && (
                  <a
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    referrerPolicy="no-referrer"
                  >
                    Open on GitHub
                  </a>
                )}
                {url && (
                  <Button onClick={() => void navigator.clipboard?.writeText(url)}>
                    Copy link
                  </Button>
                )}
                {scoped && (
                  <Button
                    onClick={() =>
                      showView({ ...view, origin: view.origin && { ...view.origin, url } })
                    }
                  >
                    Open in Forge
                  </Button>
                )}
                <Button
                  onClick={() => {
                    refresh();
                    onRefresh?.();
                  }}
                >
                  Refresh
                </Button>
              </div>
            </MoreActions>
          </div>
        </div>
        {pull && detail && (
          <PullChain
            key={detail.repository + ":" + pull.number}
            pull={pull}
            repository={detail.repository}
            repo={detail.source.repository}
            refresh={refresh}
            stale={load.stale}
          />
        )}
        {extras}
      </header>
      {load.status}
      {view.answerUrl &&
        !load.busy &&
        (load.error || mismatch) &&
        conversationGitLink(view.answerUrl)?.kind === "pull" && (
          <div className="flex items-center gap-2">
            {!load.error && <Button onClick={refresh}>Retry</Button>}
            <a
              className="text-accent underline"
              href={view.answerUrl}
              target="_blank"
              rel="noopener noreferrer"
              referrerPolicy="no-referrer"
            >
              Open on GitHub
            </a>
          </div>
        )}
      {detail && (
        <ItemSlots.Provider value={slots}>
          <Writes
            target={detail.source}
            readVersion={load.version}
            stale={load.stale}
            reload={refresh}
            accept={(source) => {
              setDetail(
                (latest) =>
                  latest && {
                    ...latest,
                    source,
                    row:
                      "run" in source
                        ? source.run
                        : "pullRequest" in source
                          ? source.pullRequest
                          : source.issue,
                    verify: verifyItem(forge, source),
                    revision: latest.revision + 1,
                  },
              );
            }}
          >
            <Slot to="meta">
              <ItemMeta row={detail.row} />
            </Slot>
            <ForgeContext.Provider value={{ ...access, verify: detail.verify }}>
              {"jobs" in detail.row ? (
                <Run run={detail.row} job={job} selectJob={selectJob} revision={detail.revision} />
              ) : (
                <Conversation
                  kind={"threads" in detail.row ? "pullRequest" : "issue"}
                  key={"threads" in detail.row ? detail.row.headCommit : detail.revision}
                  revision={detail.revision}
                >
                  {"threads" in detail.row ? (
                    <PullRequest
                      pull={detail.row}
                      restart={refresh}
                      repository={detail.source.repository}
                      revision={detail.revision}
                      linked={linked}
                      fix={proposal.startWork && (() => proposal.startWork?.("checks"))}
                    />
                  ) : (
                    <Issue issue={detail.row} restart={refresh} linked={linked} />
                  )}
                </Conversation>
              )}
            </ForgeContext.Provider>
          </Writes>
        </ItemSlots.Provider>
      )}
      {mismatch && (!view.answerUrl || (!load.busy && !load.error)) && (
        <p role="alert">
          Could not match this item to its original repository. The link has not changed.
        </p>
      )}
    </div>
  );
}
function Branch({ name }: { name: string }) {
  return (
    <code className="inline-block max-w-60 truncate rounded-mark bg-control px-1 align-bottom font-code text-code">
      <Revealed controls text={name} />
    </code>
  );
}
function ItemMeta({ row }: { row: Detail }) {
  const { view } = useForge();
  const state = useSourceState();
  const who = useWho();
  const project = state?.projects.find((p) => p.id === view.project && p.machine === view.machine);
  const name = who(("workflow" in row ? row.actor : row.author)?.login);
  const person = <Revealed controls text={name} />;
  const time = "workflow" in row ? (row.startedAt ?? row.createdAt) : row.updatedAt;
  const ago = <span title={date(time)}>{agoText(time, Date.now())}</span>;
  const unmerged = "state" in row && (row.state === "open" || row.state === "draft");
  const word = StateWord({ row });
  return (
    <p data-item-meta="" className="mt-1 min-w-0 text-small text-muted">
      {project && (
        <>
          <Revealed controls text={project.name} />{" "}
        </>
      )}
      #{row.number}
      {word && <> · {word}</>}
      {" · "}
      {"workflow" in row ? (
        <>
          <Revealed controls text={row.workflow} />
          {row.branch && (
            <>
              {" on "}
              <Branch name={row.branch} />
            </>
          )}
          {" · started by "}
          {name === "You" ? "you" : person} {ago} ·{" "}
          {row.attempt === 1 ? "first try" : `try ${row.attempt}`}
        </>
      ) : "threads" in row ? (
        <>
          {unmerged && (
            <>
              {person} {name === "You" ? "want" : "wants"} to merge{" "}
            </>
          )}
          <Branch name={row.head} /> into <Branch name={row.base} />
          {!unmerged && <>, opened by {name === "You" ? "you" : person}</>} · changed {ago}
        </>
      ) : (
        <>
          {person} opened this · changed {ago}
        </>
      )}
    </p>
  );
}
function Issue({
  issue,
  restart,
  linked,
}: {
  issue: ForgeIssue;
  restart: () => void;
  linked: ReactNode;
}) {
  const { view } = useForge();
  const { edit, disabled } = useContext(ItemEdits);
  const related = (row: ForgeIssue["subIssueItems"][number]) => (
    <RelatedRow
      key={row.number}
      item={row}
      pull={false}
      onOpen={() =>
        showView({ ...view, answerUrl: undefined, redirected: undefined, item: String(row.number) })
      }
    />
  );
  return (
    <ItemTabs
      label="Issue"
      tabs={[
        {
          value: "Overview",
          label: "Overview",
          panel: (
            <ItemColumns
              main={
                <>
                  <Markdown text={issue.body} reveal />
                  {issue.cut && <p>Body cut short.</p>}
                </>
              }
              aside={
                <>
                  <PeopleDetails row={issue} />
                  <ClosingDetails row={issue} />
                  {issue.parent && (
                    <DetailSection title="Parent">{related(issue.parent)}</DetailSection>
                  )}
                  <DetailSection
                    title="Sub-issues"
                    empty={!issue.subIssueItems.length && !issue.subIssuesMore}
                    edit={{
                      label: "Add sub-issue",
                      icon: <Plus />,
                      run: edit?.subIssue,
                      disabled,
                    }}
                  >
                    <div className="flex flex-col gap-1">
                      {issue.subIssueItems.slice(0, 50).map(related)}
                      {issue.subIssuesMore && (
                        <p className="text-small text-muted">More sub-issues are available.</p>
                      )}
                    </div>
                  </DetailSection>
                  {linked}
                </>
              }
            />
          ),
        },
        {
          value: "Activity",
          label: "Activity",
          count: issue.comments,
          panel: <Activity issue={issue} restart={restart} events={[]} />,
        },
      ]}
    />
  );
}
