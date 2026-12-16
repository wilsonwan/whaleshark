import { Copy } from "lucide-react";
import { useContext, type ReactNode } from "react";
import { IconButton } from "../ui/IconButton";
import { DetailSection, ItemColumns, ItemEdits, ItemTabs } from "./ItemFrame";
import { ClosingDetails, PeopleDetails } from "./ItemDetails";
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
import { date } from "./Rows";

function Thread({ thread: t }: { thread: ForgeThread }) {
  const tools = useContext(PullTools);
  const place =
    t.line === null ? "" : " line " + (t.startLine === null ? "" : t.startLine + "–") + t.line;
  return (
    <div
      role="group"
      aria-label={plainText(t.path) + " " + t.side + place}
      className="my-2  px-3 font-sans"
    >
      <PathText text={t.path} /> <Revealed controls text={t.side + place} />{" "}
      <Badge>{t.resolved ? "Resolved" : "Unresolved"}</Badge>{" "}
      {t.outdated && <Badge>Outdated</Badge>}
      {t.comments.map((item) => (
        <Comment key={item.id} item={item} />
      ))}
      {tools?.thread(t)}
      {t.commentsMore && <p>More comments are available in this thread.</p>}
    </div>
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
                    <span className="flex items-center gap-1.5">
                      <code aria-hidden className="font-code text-code" title={p.headCommit}>
                        {p.headCommit.slice(0, 7)}
                      </code>
                      <span className="sr-only">
                        <Revealed controls text={p.headCommit} />
                      </span>
                      <IconButton
                        label="Copy commit"
                        icon={<Copy />}
                        onClick={() => void navigator.clipboard?.writeText(p.headCommit)}
                      />
                    </span>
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
          count: p.comments + p.reviews.length,
          panel: (
            <>
              {p.reviews.map((r, i) => (
                <p key={i}>
                  <Revealed
                    controls
                    text={
                      (r.author?.login ?? "ghost") + " · " + r.state + " · " + date(r.submittedAt)
                    }
                  />
                </p>
              ))}
              <Comments key={revision} issue={p} restart={restart} />
              <h3 className="font-medium">Review threads</h3>
              {threads.map(renderThread)}
              {p.threadsMore && <p>More review threads are available.</p>}
              <h3 className="font-medium">Commits</h3>
              {commits.length < p.commitsTotal && (
                <p>
                  Showing {commits.length} of {p.commitsTotal} commits.
                </p>
              )}
              {commits.map((c) => (
                <p key={c.id}>
                  <Revealed
                    controls
                    text={[
                      c.headline,
                      c.author?.login ?? "ghost",
                      date(c.committedAt),
                      c.id.slice(0, 7),
                    ].join(" · ")}
                  />
                </p>
              ))}
            </>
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
