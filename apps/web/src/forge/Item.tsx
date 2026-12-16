import { rememberIssue } from "../sessions/issue-link";
import { ok } from "../sessions/project-actions";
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
import { Markdown } from "../markdown/Markdown";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import { registerActions, repositoryKey, setShownNumber, showListOf } from "./navigation";
import { ForgeContext, useForge, useRead } from "./reads";
import { date, SessionsOn } from "./Rows";
import { agoText } from "../sessions/time";
import { IconButton } from "../ui/IconButton";
import { ArrowLeft, Plus } from "lucide-react";
import {
  DetailSection,
  ItemColumns,
  ItemEdits,
  ItemSlots,
  ItemTabs,
  MoreActions,
} from "./ItemFrame";
import { ClosingDetails, PeopleDetails, RelatedRow, StateChip } from "./ItemDetails";
import { useProposal } from "./Start";
import { Comments, Conversation } from "./Comments";
import { PullRequest } from "./PullRequest";
import { Run } from "./Run";
import type { Reply } from "./source";

type Detail = ForgeIssue | ForgePullRequest | ForgeRun;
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
  const { forge, view, redirect, scoped } = access;
  const [detail, setDetail] = useState<{
    source: Reply<"issue" | "pullRequest" | "run">;
    row: Detail;
    revision: number;
    repository: string;
    verify: Verify;
  }>();
  const expectedRepository = useRef(view.repository);
  const [job, selectJob] = useState(view.job);
  const [mismatch, setMismatch] = useState(false);
  const load = useRead();
  const proposal = useProposal(
    detail?.verify,
    detail && "threads" in detail.row ? detail.row : undefined,
  );
  const number = Number(view.item);
  const row = detail?.row;
  const shown = !!row;
  useEffect(() => {
    onShown?.(shown);
    return () => onShown?.(false);
  }, [onShown, shown]);
  useEffect(() => {
    if (row) setShownNumber(view, row.number);
  }, [view, row]);
  const pull = row && "threads" in row ? row : undefined;
  const marked = useRef("");
  const markSeen = useEffectEvent(() => {
    if (!pull || !document.hasFocus()) return;
    const at = pull.number + "@" + pull.updatedAt;
    if (marked.current === at || isConfirmedSeen(pull, view.project, pull.updatedAt)) return;
    marked.current = at;
    rememberSeen(pull, view.project, pull.updatedAt);
    const forget = () => {
      if (marked.current === at) marked.current = "";
    };
    forge.markSeen({ number: pull.number, updatedAt: pull.updatedAt }).then((outcome) => {
      if (outcome.ok) confirmSeen(pull, view.project, pull.updatedAt);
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
  }, [seenNumber, seenAt]);
  const page = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (scoped) return;
    const leave = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (page.current?.querySelector("[data-forge-form]")) return;
      if (document.querySelector("[role='dialog'], [role='menu'], [role='listbox']")) return;
      showListOf(view);
    };
    window.addEventListener("keydown", leave);
    return () => window.removeEventListener("keydown", leave);
  }, [scoped, view]);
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
    const options = refresh ? { refresh: true } : {};
    const pull = view.tab === "pullRequests";
    load.read<Reply<"issue" | "pullRequest" | "run">>(
      () =>
        view.tab === "runs"
          ? forge.run({ run: view.item!, ...options })
          : pull
            ? forge.pullRequest({ number, ...options })
            : forge.issue({ number, ...options }),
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
  const url = githubAddress(row?.url);
  const startable = row && !("jobs" in row);
  const loadItem = useEffectEvent(() => {
    read();
  });
  useLayoutEffect(() => {
    loadItem();
  }, []);
  useLayoutEffect(() =>
    scoped
      ? undefined
      : registerActions({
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
  const [claimed, setClaimed] = useState(0);
  const claimPrimary = useCallback(
    (claim: boolean) => setClaimed((count) => count + (claim ? 1 : -1)),
    [],
  );
  const slots = useMemo(() => ({ primary, more, claimPrimary }), [primary, more, claimPrimary]);
  return (
    <div ref={page} className="@container flex flex-col gap-3">
      <header className="flex flex-col gap-1">
        <div className="flex flex-wrap items-start gap-x-2 gap-y-2">
          {!scoped && (
            <IconButton
              label="Show list"
              tooltip="Back to the list"
              icon={<ArrowLeft />}
              className="mt-0.5"
              onClick={() => showListOf(view)}
            />
          )}
          <div className="min-w-0 flex-1 basis-0">
            <h2 data-focus="" tabIndex={-1} className="w-fit max-w-full text-title font-semibold">
              {row ? (
                <>
                  <Revealed controls text={row.title} />{" "}
                  <span className="font-normal text-muted">#{row.number}</span>
                </>
              ) : load.busy ? (
                "Loading…"
              ) : (
                "Item unavailable"
              )}
            </h2>
          </div>
          <div className="order-3 flex basis-full flex-wrap items-center gap-2 @2xl:order-none @2xl:ml-auto @2xl:shrink-0 @2xl:basis-auto">
            {startable && proposal.controls(claimed === 0)}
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
          {row && (
            <div className="order-2 min-w-0 basis-full @2xl:order-none">
              <ItemMeta row={row} indent={!scoped} />
            </div>
          )}
        </div>
        {extras}
      </header>
      {load.status}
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
            <ForgeContext.Provider value={{ ...access, verify: detail.verify }}>
              {"jobs" in detail.row ? (
                <Run run={detail.row} job={job} selectJob={selectJob} revision={detail.revision} />
              ) : (
                <Conversation
                  key={"threads" in detail.row ? detail.row.headCommit : detail.revision}
                  revision={detail.revision}
                >
                  {"threads" in detail.row ? (
                    <PullRequest
                      pull={detail.row}
                      restart={refresh}
                      repository={detail.repository}
                      revision={detail.revision}
                      linked={linked}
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
      {mismatch && (
        <p role="alert">
          Could not match this item to its original repository. The link has not changed.
        </p>
      )}
    </div>
  );
}
function ItemMeta({ row, indent }: { row: Detail; indent: boolean }) {
  const time = "workflow" in row ? row.createdAt : row.updatedAt;
  return (
    <p
      className={cx(
        "flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-small text-muted",
        indent && "@md:pl-9",
      )}
    >
      <StateChip row={row} />
      {"workflow" in row ? (
        <Revealed
          controls
          text={[row.workflow, row.branch, row.event, row.actor?.login ?? "ghost"]
            .filter(Boolean)
            .join(" · ")}
        />
      ) : (
        <>
          <span className="font-medium text-primary">
            <Revealed controls text={row.author?.login ?? "ghost"} />
          </span>
          {"threads" in row ? (
            <>
              {row.state === "merged" ? "merged" : "wants to merge"}
              <code className="max-w-60 truncate rounded-sm bg-surface-2 px-1 font-code text-code">
                <Revealed controls text={row.head} />
              </code>
              into
              <code className="max-w-60 truncate rounded-sm bg-surface-2 px-1 font-code text-code">
                <Revealed controls text={row.base} />
              </code>
            </>
          ) : (
            "opened this issue"
          )}
        </>
      )}
      <span aria-hidden>·</span>
      <span title={date(time)}>{agoText(time, Date.now())}</span>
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
      onOpen={() => showView({ ...view, redirected: undefined, item: String(row.number) })}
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
                    edit={{
                      label: "Add sub-issue",
                      icon: <Plus />,
                      run: edit?.subIssue,
                      disabled,
                    }}
                  >
                    <div className="flex flex-col gap-1">
                      {issue.subIssueItems.slice(0, 50).map(related)}
                      {!issue.subIssueItems.length && <p className="text-small text-muted">None</p>}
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
          panel: <Comments issue={issue} restart={restart} />,
        },
      ]}
    />
  );
}
