import { useContext, type ReactNode } from "react";
import { DetailSection, ItemColumns } from "../ui/ItemColumns";
import { ItemEdits, ItemTabs } from "./ItemFrame";
import { ClosingDetails, CommitHash, PeopleDetails, useWho } from "./ItemDetails";
import { StatusCard } from "./StatusCard";
import { PullTools } from "./PullActions";
import type { ForgePullRequest, ForgeThread } from "@whaleshark/protocol";
import { PathText } from "../git/PathText";
import { plainText } from "../git/paths";
import { Markdown } from "../markdown";
import { Badge } from "../ui/Badge";
import { Revealed } from "../ui/Revealed";
import { Activity, Comment, type ActivityEvent } from "./Comments";
import type { Reply } from "./source";
import { repositoryKey } from "./navigation";
import { Files } from "./Files";
import { Ago } from "./Rows";
import { Eye, GitCommitHorizontal } from "lucide-react";

const reviewWords: Record<ForgePullRequest["reviews"][number]["state"], string> = {
  approved: "approved",
  "changes-requested": "asked for changes",
  commented: "reviewed",
  dismissed: "review dismissed",
};

function Thread({ thread: t }: { thread: ForgeThread }) {
  const tools = useContext(PullTools);
  const place =
    t.line === null ? "" : " line " + (t.startLine === null ? "" : t.startLine + "–") + t.line;
  const actions = tools?.thread(t);
  return (
    <div
      role="group"
      aria-label={plainText(t.path) + " " + t.side + place}
      className="mx-2 my-2 overflow-hidden rounded-card border border-line-strong border-l-accent bg-sheet font-ui text-ui text-primary whitespace-normal"
    >
      <p className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-1.5 text-small">
        <span className="min-w-0 truncate font-medium">
          <PathText text={t.path} />
        </span>
        <span className="text-muted">
          <Revealed controls text={t.side + place} />
        </span>
        <Badge>{t.resolved ? "Resolved" : "Unresolved"}</Badge>
        {t.outdated && <Badge>Outdated</Badge>}
      </p>
      <div className="divide-y divide-line">
        {t.comments.map((item) => (
          <Comment key={item.id} item={item} bare />
        ))}
      </div>
      {t.commentsMore && (
        <p className="px-3 pb-2 text-small text-muted">
          More comments are available in this thread.
        </p>
      )}
      {actions && (
        <div className="flex flex-wrap gap-2 border-t border-line px-3 py-2">{actions}</div>
      )}
    </div>
  );
}
function Event({ children }: { children: ReactNode }) {
  return (
    <p className="flex min-w-0 items-center gap-2 px-1 text-small text-muted [&_svg]:size-3.5 [&_svg]:shrink-0">
      {children}
    </p>
  );
}
export function PullRequest({
  pull: p,
  restart,
  repository,
  revision,
  linked,
  fix,
}: {
  pull: ForgePullRequest;
  restart: () => void;
  repository: Reply<"pullRequest">["repository"];
  revision: number;
  linked: ReactNode;
  /** Starts a session that fixes the failed checks. */
  fix?: () => void;
}) {
  const { login } = useContext(ItemEdits);
  const who = useWho();
  const threads = p.threads;
  const renderThread = (thread: ForgeThread) => <Thread key={thread.id} thread={thread} />;
  const commits = p.commits.slice(-100);
  const events: ActivityEvent[] = [
    ...(commits.length < p.commitsTotal
      ? [
          {
            key: "commits",
            at: 0,
            content: (
              <p className="text-small text-muted">
                Showing {commits.length} of {p.commitsTotal} commits.
              </p>
            ),
          },
        ]
      : []),
    ...commits.map((c) => ({
      key: "commit:" + c.id,
      at: c.committedAt,
      content: (
        <Event>
          <GitCommitHorizontal aria-hidden />
          <span className="min-w-0 truncate text-primary">
            <Revealed controls text={c.headline} />
          </span>
          <span className="max-w-32 shrink-0 truncate">
            <Revealed controls text={who(c.author?.login)} />
          </span>
          <code className="shrink-0 font-code text-code">{c.id.slice(0, 7)}</code>
          <span className="shrink-0 whitespace-nowrap">
            <Ago time={c.committedAt} />
          </span>
        </Event>
      ),
    })),
    ...p.reviews.map((r, i) => ({
      key: "review:" + i,
      at: r.submittedAt,
      content: (
        <>
          <Event>
            <Eye aria-hidden />
            <span className="font-medium text-primary">
              <Revealed controls text={who(r.author?.login)} />
            </span>
            {reviewWords[r.state]}
            <Ago time={r.submittedAt} />
          </Event>
          {r.body && <Markdown text={r.body} reveal />}
          {r.cut && <p>Body cut short.</p>}
        </>
      ),
    })),
    ...threads.map((thread) => ({
      key: "thread:" + thread.id,
      at: thread.comments[0]?.createdAt ?? Number.MAX_SAFE_INTEGER,
      content: renderThread(thread),
    })),
    ...(p.threadsMore
      ? [
          {
            key: "threads",
            at: Number.MAX_SAFE_INTEGER,
            content: <p className="text-small text-muted">More review threads are available.</p>,
          },
        ]
      : []),
  ];
  return (
    <ItemTabs
      label="Pull request"
      end={
        <>
          <span className="text-diff-add-fg">+{p.additions}</span>
          <span className="ml-1.5 text-diff-del-fg">−{p.deletions}</span>
        </>
      }
      tabs={[
        {
          value: "Overview",
          label: "Overview",
          panel: (
            <ItemColumns
              main={
                <>
                  <StatusCard
                    pull={p}
                    repository={repositoryKey(repository)}
                    login={login}
                    fix={fix}
                  />
                  <Markdown text={p.body} reveal />
                  {p.cut && <p>Body cut short.</p>}
                </>
              }
              aside={
                <>
                  <PeopleDetails row={p} />
                  <ClosingDetails row={p} />
                  <DetailSection title="Newest commit">
                    <CommitHash id={p.headCommit} />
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
          count: p.comments + p.reviews.length + threads.length,
          panel: <Activity key={revision} issue={p} restart={restart} events={events} />,
        },
        {
          value: "Files",
          label: "Files",
          count: p.changedFiles,
          panel: (
            <>
              <p className="flex items-center gap-1.5 text-small text-muted">
                At commit <CommitHash id={p.headCommit} />
              </p>
              <Files
                number={p.number}
                comparison={{ repository, headCommit: p.headCommit, base: p.base }}
                revision={revision}
                threads={threads}
                renderThread={renderThread}
              />
            </>
          ),
        },
      ]}
    />
  );
}
