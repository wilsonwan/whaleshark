import { resultTone } from "./Rows";
import { useContext } from "react";
import { PullTools } from "./PullActions";
import type { ForgePullRequest, ForgeThread } from "@whaleshark/protocol";
import { githubAddress } from "../git/publish";
import { PathText } from "../git/PathText";
import { plainText } from "../git/paths";
import { showView } from "../history/history";
import { Markdown } from "../markdown/Markdown";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { Tabs } from "../ui/Tabs";
import { Comments, Comment } from "./Comments";
import { Files } from "./Files";
import { date } from "./Rows";
import { listFor, type ForgeView } from "./navigation";
import { useForge } from "./reads";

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
function Checks({
  checks,
  repository,
}: {
  checks: ForgePullRequest["checks"];
  repository: string;
}) {
  const { view } = useForge();
  const { passed, failed, pending, skipped } = checks.counts;
  const items = checks.items.slice(0, 100);
  return (
    <>
      {items.length > 0 && (
        <p className="flex gap-2 text-small text-muted">
          {passed > 0 && <span className="text-diff-add-fg">{passed} passed</span>}
          {failed > 0 && <span className="text-diff-del-fg">{failed} failed</span>}
          {pending > 0 && <span>{pending} pending</span>}
          {skipped > 0 && <span>{skipped} skipped</span>}
        </p>
      )}
      {items.map(({ name, state, run, job, url }, i) => {
        const text = (
          <span className={resultTone(state)}>
            <Revealed controls text={name + " · " + state} />
          </span>
        );
        const href = githubAddress(url);
        return (
          <div key={i}>
            {run && job ? (
              <Button
                onClick={() => showView({ ...listFor(view, "runs"), repository, item: run, job })}
              >
                {text}
              </Button>
            ) : href ? (
              <a className="underline" href={href} target="_blank" rel="noreferrer">
                {text}
              </a>
            ) : (
              text
            )}
          </div>
        );
      })}
      {checks.truncated && <p>Showing {items.length} checks. More are available.</p>}
    </>
  );
}
const sections = new WeakMap<ForgeView, string>();
export function PullRequest({
  pull: p,
  restart,
  repository,
  revision,
}: {
  pull: ForgePullRequest;
  restart: () => void;
  repository: string;
  revision: number;
}) {
  const { view } = useForge();
  const threads = p.threads;
  const renderThread = (thread: ForgeThread) => <Thread key={thread.id} thread={thread} />;
  const commits = p.commits.slice(-100);
  return (
    <>
      <p>
        <Revealed
          controls
          text={[
            "Head " + p.headCommit,
            "Assignees " +
              (p.assignees.map((a) => a.login).join(", ") || "none") +
              (p.assigneesMore ? " (more assignees)" : ""),
            "Milestone " + (p.milestone?.title ?? "none"),
            "Requested reviewers " +
              (p.requestedReviewers.map((a) => a.login).join(", ") || "none"),
            "Automatic merging " + (p.autoMerge ? "on" : "off"),
          ].join(" · ")}
        />
      </p>
      <Tabs
        aria-label="Pull request"
        defaultValue={sections.get(view) ?? "Conversation"}
        onValueChange={(value) => sections.set(view, value)}
        tabs={[
          {
            value: "Conversation",
            label: "Conversation",
            panel: (
              <>
                <Markdown text={p.body} reveal />
                {p.cut && <p>Body cut short.</p>}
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
                <h3>Review threads</h3>

                {threads.map(renderThread)}
                {p.threadsMore && <p>More review threads are available.</p>}
              </>
            ),
          },
          {
            value: "Commits",
            label: "Commits",
            panel: (
              <>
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
            value: "Checks",
            label: "Checks",
            panel: <Checks checks={p.checks} repository={repository} />,
          },
          {
            value: "Files changed",
            label: "Files changed",
            panel: (
              <Files
                number={p.number}
                revision={revision}
                threads={threads}
                renderThread={renderThread}
              />
            ),
          },
        ]}
      />
    </>
  );
}
