import type { ForgeComment, ForgeIssue } from "@whaleshark/protocol";
import { useLayoutEffect, useState } from "react";
import { githubAddress } from "../git/publish";
import { showView } from "../history/history";
import { Markdown } from "../markdown/Markdown";
import { useConnection } from "../sessions/data";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { registerActions, summaries, type Row } from "./navigation";
import { useForge, useRead } from "./reads";
import { date, rowName, Summary } from "./Rows";
import { useProposal } from "./Start";

export function Item() {
  const { forge, view, redirect } = useForge();
  const connection = useConnection();
  const held = summaries.get(view);
  const [row, setRow] = useState<Row | ForgeIssue | undefined>(
    held?.connection === connection ? held.row : undefined,
  );
  const load = useRead();
  const proposal = useProposal();
  const number = Number(view.item);
  function read(refresh = false) {
    const options = refresh ? { refresh: true } : {};
    if (view.tab === "issues")
      load.read(
        () => forge.issue({ number, ...options }),
        (r) => setRow(r.issue),
        (failure) => {
          if (
            failure.code !== "not_found" ||
            failure.message !== "#" + number + " is a pull request."
          )
            return false;
          redirect({ ...view, tab: "pullRequests" });
          return true;
        },
      );
    else if (view.tab === "runs")
      load.read(
        () => forge.run({ run: view.item!, ...options }),
        (r) => setRow(r.run),
      );
    else
      load.read(
        () => forge.pullRequest({ number, ...options }),
        (r) => setRow(r.pullRequest),
      );
  }
  const url = githubAddress(row?.url);
  const issue = row && "subIssueItems" in row ? row : undefined;
  const refresh = () => {
    summaries.delete(view);
    read(true);
  };
  useLayoutEffect(() => {
    if (!row) read();
  }, []);
  useLayoutEffect(() =>
    registerActions({
      refresh,
      external: url ? () => window.open(url, "_blank", "noopener,noreferrer") : undefined,
      start: issue ? proposal.start : undefined,
    }),
  );
  return (
    <>
      <h2 data-focus="" tabIndex={-1} className="text-title font-semibold">
        {row ? <Revealed controls text={rowName(row)} /> : "Loading…"}
      </h2>
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={refresh}>Refresh</Button>
        <Button onClick={() => showView({ ...view, item: undefined })}>Show list</Button>
        {url && (
          <a
            className="text-accent underline"
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            referrerPolicy="no-referrer"
          >
            Open on GitHub
          </a>
        )}
        {issue && proposal.controls}
      </div>
      {load.status}
      {row && <Summary row={row} />}
      {issue && <Issue issue={issue} restart={refresh} />}
    </>
  );
}

function Issue({ issue, restart }: { issue: ForgeIssue; restart: () => void }) {
  const { view } = useForge();
  function related(row: ForgeIssue["subIssueItems"][number]) {
    return (
      <Button key={row.number} onClick={() => showView({ ...view, item: String(row.number) })}>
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

export function appendComments(before: ForgeComment[], page: ForgeIssue["commentPage"]) {
  const room = 500 - before.length;
  return {
    items: before.concat(page.items.slice(0, room)),
    next: page.next,
    more: page.items.length > room || !!page.next,
  };
}
function Comments({ issue, restart }: { issue: ForgeIssue; restart: () => void }) {
  const { forge } = useForge();
  const [page, setPage] = useState(() => appendComments([], issue.commentPage));
  const [whole, setWhole] = useState<ForgeComment>();
  const [selected, setSelected] = useState<string>();
  const load = useRead();
  const expand = useRead();
  useLayoutEffect(() => {
    load.cancel();
    expand.cancel();
    setWhole(undefined);
    setSelected(undefined);
    setPage(appendComments([], issue.commentPage));
  }, [issue]);
  function more() {
    load.read(
      () => forge.comments({ number: issue.number, cursor: page.next! }),
      (next) => setPage(appendComments(page.items, next)),
      (failure) => {
        if (failure.code !== "invalid_params") return false;
        restart();
        return true;
      },
    );
  }
  return (
    <section aria-label="Comments">
      {page.items.map((item) => {
        const comment = whole?.id === item.id ? whole : item;
        return (
          <article key={item.id} className="border-t border-line py-3">
            <p className="text-small text-muted">
              <Revealed controls text={comment.author?.login ?? "ghost"} /> ·{" "}
              {date(comment.createdAt)}
              {comment.fromApp === true && " · Sent from Whaleshark"}
            </p>
            <Markdown text={comment.body} reveal />
            {comment.cut &&
              (whole === comment ? (
                <p>This comment is still cut short.</p>
              ) : (
                <Button
                  disabled={selected === item.id && expand.busy}
                  onClick={() => {
                    setSelected(item.id);
                    setWhole(undefined);
                    expand.read(
                      () => forge.comment({ id: item.id }),
                      (r) => setWhole(r.comment),
                    );
                  }}
                >
                  Show the whole comment
                </Button>
              ))}
            {selected === item.id && expand.status}
          </article>
        );
      })}
      {page.items.length === 500
        ? page.more && <p>Showing the first 500 comments.</p>
        : page.next && (
            <Button disabled={load.busy} onClick={more}>
              Load more comments
            </Button>
          )}
      {load.status}
    </section>
  );
}
