import { useContext, type ReactNode } from "react";
import { DetailSection, ItemColumns, ItemEdits, ItemTabs } from "./ItemFrame";
import { ClosingDetails, CommitHash, PeopleDetails } from "./ItemDetails";
import { StatusCard } from "./StatusCard";
import { PullTools } from "./PullActions";
import type { ForgePullRequest, ForgeThread } from "@whaleshark/protocol";
import { PathText } from "../git/PathText";
import { plainText } from "../git/paths";
import { Markdown } from "../markdown/Markdown";
import { Badge } from "../ui/Badge";
import { Revealed } from "../ui/Revealed";
import { Comments, Comment } from "./Comments";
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
      className="my-2 overflow-hidden rounded-lg border border-line bg-surface font-sans text-primary whitespace-normal"
    >
      <p className="flex flex-wrap items-center gap-2 border-b border-line bg-surface-2 px-3 py-1.5 text-small">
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
}: {
  pull: ForgePullRequest;
  restart: () => void;
  repository: string;
  revision: number;
  linked: ReactNode;
}) {
  const { login } = useContext(ItemEdits);
  const threads = p.threads;
  const renderThread = (thread: ForgeThread) => <Thread key={thread.id} thread={thread} />;
  const commits = p.commits.slice(-100);
  return (
    <ItemTabs
      label="Pull request"
      end={
        <>
          {p.additions > 0 && <span className="text-diff-add-fg">+{p.additions}</span>}
          {p.deletions > 0 && <span className="ml-1.5 text-diff-del-fg">−{p.deletions}</span>}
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
                  <StatusCard pull={p} repository={repository} login={login} />
                  <Markdown text={p.body} reveal />
                  {p.cut && <p>Body cut short.</p>}
                </>
              }
              aside={
                <>
                  <PeopleDetails row={p} />
                  <ClosingDetails row={p} />
                  <DetailSection title="Head commit">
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
          panel: (
            <div className="flex flex-col gap-3">
              {p.reviews.map((r, i) => (
                <Event key={i}>
                  <Eye aria-hidden />
                  <span className="font-medium text-primary">
                    <Revealed controls text={r.author?.login ?? "ghost"} />
                  </span>
                  {reviewWords[r.state]}
                  <Ago time={r.submittedAt} />
                </Event>
              ))}
              <Comments key={revision} issue={p} restart={restart} />
              {threads.length > 0 && (
                <section aria-label="Review threads" className="flex flex-col">
                  <h3 className="text-small font-medium text-muted">Review threads</h3>
                  {threads.map(renderThread)}
                </section>
              )}
              {p.threadsMore && (
                <p className="text-small text-muted">More review threads are available.</p>
              )}
              <section aria-label="Commits" className="flex flex-col gap-1">
                <h3 className="text-small font-medium text-muted">Commits</h3>
                {commits.length < p.commitsTotal && (
                  <p className="text-small text-muted">
                    Showing {commits.length} of {p.commitsTotal} commits.
                  </p>
                )}
                {commits.map((c) => (
                  <Event key={c.id}>
                    <GitCommitHorizontal aria-hidden />
                    <span className="min-w-0 truncate text-primary">
                      <Revealed controls text={c.headline} />
                    </span>
                    <Revealed controls text={c.author?.login ?? "ghost"} />
                    <code className="font-code text-code">{c.id.slice(0, 7)}</code>
                    <Ago time={c.committedAt} />
                  </Event>
                ))}
              </section>
            </div>
          ),
        },
        {
          value: "Files",
          label: "Files",
          count: p.changedFiles,
          panel: (
            <>
              <p className="text-small text-muted">
                At commit{" "}
                <code className="font-code text-code break-all">
                  <Revealed controls text={p.headCommit} />
                </code>
              </p>
              <Files
                number={p.number}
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
