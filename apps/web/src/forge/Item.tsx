import { rememberIssue } from "../sessions/issue-link";
import { ok } from "../sessions/project-actions";
import { Writes } from "./Writes";
import { createdNotices } from "./work";
import { verifyItem, type Verify } from "./identity";
import type { ForgeIssue, ForgePullRequest, ForgeRun } from "@whaleshark/protocol";
import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { githubAddress } from "../git/publish";
import { showView } from "../history/history";
import { Markdown } from "../markdown/Markdown";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { listFor, registerActions, repositoryKey } from "./navigation";
import { ForgeContext, useForge, useRead } from "./reads";
import { date, RowTitle, Summary } from "./Rows";
import { useProposal } from "./Start";
import { Comments, Conversation } from "./Comments";
import { PullRequest } from "./PullRequest";
import { Run } from "./Run";
import type { Reply } from "./source";

type Detail = ForgeIssue | ForgePullRequest | ForgeRun;
export type WatchLinks = Pick<ForgePullRequest, "sessions" | "number" | "state"> &
  Pick<Reply<"pullRequest">, "repository">;
export function Item({ remember }: { remember: (links?: WatchLinks) => void }) {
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
  return (
    <>
      <h2 data-focus="" tabIndex={-1} className="text-title font-semibold">
        {row ? <RowTitle row={row} /> : load.busy ? "Loading…" : "Item unavailable"}
      </h2>
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={refresh}>Refresh</Button>
        {!scoped && <Button onClick={() => showView(listFor(view))}>Show list</Button>}
        {url && (
          <a
            className="text-muted underline"
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            referrerPolicy="no-referrer"
          >
            Open on GitHub
          </a>
        )}
        {startable && proposal.controls}
      </div>
      {load.status}
      {detail && (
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
          {row && (
            <Summary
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
          )}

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
                  />
                ) : (
                  <Issue issue={detail.row} restart={refresh} />
                )}
              </Conversation>
            )}
          </ForgeContext.Provider>
        </Writes>
      )}
      {mismatch && (
        <p role="alert">
          Could not match this item to its original repository. The link has not changed.
        </p>
      )}
    </>
  );
}
function Issue({ issue, restart }: { issue: ForgeIssue; restart: () => void }) {
  const { view } = useForge();
  function related(row: ForgeIssue["subIssueItems"][number]) {
    return (
      <Button
        key={row.number}
        onClick={() => showView({ ...view, redirected: undefined, item: String(row.number) })}
      >
        <Revealed controls text={"#" + row.number + " " + row.title + " · " + row.state} />
      </Button>
    );
  }
  return (
    <>
      <p>Created {date(issue.createdAt)}</p>
      {issue.parent && <div>Parent {related(issue.parent)}</div>}
      <Markdown text={issue.body} reveal />
      {issue.cut && <p>Body cut short.</p>}
      {issue.subIssueItems.length > 0 && (
        <div className="flex flex-col items-start gap-1">
          <h3>Sub-issues</h3>
          {issue.subIssueItems.slice(0, 50).map(related)}
        </div>
      )}
      {issue.subIssuesMore && <p>More sub-issues are available.</p>}
      <Comments issue={issue} restart={restart} />
    </>
  );
}
