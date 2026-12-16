import { mergeCaveats } from "./ListRow";
import type { ForgePullRequest } from "@whaleshark/protocol";
import {
  ChevronDown,
  ChevronUp,
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleX,
  GitMerge,
} from "lucide-react";
import { useContext, useEffect, useState, type ReactNode } from "react";
import { githubAddress } from "../git/publish";
import { showView } from "../history/history";
import { states } from "../sessions/SessionRow";
import { agoText } from "../sessions/time";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import { ItemEdits } from "./ItemFrame";
import { listFor } from "./navigation";
import { useForge } from "./reads";
import { date, elapsed, resultTone } from "./Rows";

const NeedsYou = states["needs-you"][0];
type Check = ForgePullRequest["checks"]["items"][number];

const checkIcons = {
  passed: CircleCheck,
  failed: CircleX,
  pending: CircleDot,
  skipped: CircleDashed,
};
const checkTones = {
  passed: resultTone("passed"),
  failed: resultTone("failed"),
  pending: "text-working",
  skipped: "text-muted",
};

function Row({
  icon,
  title,
  detail,
  after,
  children,
}: {
  icon: ReactNode;
  title: string;
  detail?: ReactNode;
  after?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-2 px-3 py-2.5">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 shrink-0 [&_svg]:size-4">{icon}</span>
        <div className="min-w-0 flex-1">
          <h3 className="font-medium">{title}</h3>
          {detail && <p className="text-small text-muted">{detail}</p>}
        </div>
        {after}
      </div>
      {children}
    </section>
  );
}

function CheckLine({ check, repository }: { check: Check; repository: string }) {
  const { view } = useForge();
  const { rerunFailed, disabled } = useContext(ItemEdits);
  const Icon = checkIcons[check.state];
  const href = githubAddress(check.url);
  const took = elapsed(check.startedAt, check.completedAt);
  return (
    <li className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 items-center gap-2 text-small">
        <Icon aria-label={check.state} className={"size-3.5 shrink-0 " + checkTones[check.state]} />
        <span className="min-w-0 flex-1 truncate">
          <Revealed controls text={check.name} />
        </span>
        {took && <span className="shrink-0 text-muted">{took}</span>}
        {check.run && check.job ? (
          <Button
            aria-label={"Open log of " + check.name}
            onClick={() =>
              showView({ ...listFor(view, "runs"), repository, item: check.run, job: check.job })
            }
          >
            Open log
          </Button>
        ) : (
          href && (
            <a className="shrink-0 underline" href={href} target="_blank" rel="noreferrer">
              Details
            </a>
          )
        )}
        {check.state === "failed" && check.run && rerunFailed && (
          <Button
            aria-label={"Rerun failed jobs of " + check.name}
            disabled={disabled}
            onClick={() => rerunFailed(check.run!)}
          >
            Rerun failed
          </Button>
        )}
      </div>
      {check.state === "failed" && check.job && <Excerpt job={check.job} />}
    </li>
  );
}

type Line = { line: number; text: string };
function Excerpt({ job }: { job: string }) {
  const { forge } = useForge();
  const [read, setRead] = useState<{ job: string; lines: Line[] }>();
  useEffect(() => {
    let live = true;
    void forge.logEnd({ job }).then((result) => {
      if (live && result.ok) setRead({ job, lines: result.value.lines });
    });
    return () => {
      live = false;
    };
  }, [forge, job]);
  const lines = read?.job === job ? read.lines : [];
  if (!lines.length) return null;
  return (
    <pre
      aria-label="End of the log"
      className="ml-5.5 max-h-48 overflow-auto rounded-md bg-surface-2 px-3 py-2 font-code text-code"
    >
      {lines.map((line) => (
        <div key={line.line} className="flex gap-3">
          <span className="w-12 shrink-0 text-right text-subtle select-none">{line.line}</span>
          <span className="min-w-0 whitespace-pre-wrap">
            <Revealed controls text={line.text} />
          </span>
        </div>
      ))}
    </pre>
  );
}

const checkKey = (check: ForgePullRequest["checks"]["items"][number], index: number) =>
  check.job ? "job:" + check.job : "check:" + check.name + ":" + index;

function Checks({
  checks,
  repository,
}: {
  checks: ForgePullRequest["checks"];
  repository: string;
}) {
  const { passed, failed, pending, skipped } = checks.counts;
  const total = passed + failed + pending + skipped;
  const [open, setOpen] = useState(failed > 0);
  const [showPassed, setShowPassed] = useState(false);
  if (!total && !checks.items.length) return null;
  const items = checks.items.slice(0, 100);
  const loud = items.filter((c) => c.state === "failed" || c.state === "pending");
  const quiet = items.filter((c) => c.state === "passed" || c.state === "skipped");
  const finished = items.every((c) => c.completedAt) && items.length > 0;
  const last = Math.max(...items.map((c) => c.completedAt ?? 0));
  const title = failed
    ? `${failed} of ${total} checks failed`
    : pending
      ? `${pending} of ${total} checks running`
      : total === 1
        ? "1 check passed"
        : `All ${total} checks passed`;
  const Icon = failed ? CircleX : pending ? CircleDot : CircleCheck;
  const tone = failed ? checkTones.failed : pending ? checkTones.pending : checkTones.passed;
  return (
    <Row
      icon={<Icon aria-hidden className={tone} />}
      title={title}
      detail={
        finished && last > 0 ? (
          <span title={date(last)}>Finished {agoText(last, Date.now())}</span>
        ) : undefined
      }
      after={
        <IconButton
          label={open ? "Hide checks" : "Show checks"}
          aria-expanded={open}
          icon={open ? <ChevronUp /> : <ChevronDown />}
          onClick={() => setOpen(!open)}
        />
      }
    >
      {open && (
        <div className="flex flex-col gap-2 pl-7">
          <p className="flex gap-2 text-small text-muted">
            {passed > 0 && <span className={checkTones.passed}>{passed} passed</span>}
            {failed > 0 && <span className={checkTones.failed}>{failed} failed</span>}
            {pending > 0 && <span>{pending} pending</span>}
            {skipped > 0 && <span>{skipped} skipped</span>}
          </p>
          <ul className="flex flex-col gap-1.5">
            {loud.map((check, i) => (
              <CheckLine key={checkKey(check, i)} check={check} repository={repository} />
            ))}
          </ul>
          {quiet.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <p className="flex items-center gap-2 text-small text-muted">
                <CircleCheck aria-hidden className={"size-3.5 " + checkTones.passed} />
                <span className="flex-1">{quiet.length} passed or skipped</span>
                <IconButton
                  label="Passed checks"
                  aria-expanded={showPassed}
                  icon={showPassed ? <ChevronUp /> : <ChevronDown />}
                  onClick={() => setShowPassed(!showPassed)}
                />
              </p>
              {showPassed && (
                <ul className="flex flex-col gap-1.5">
                  {quiet.map((check, i) => (
                    <CheckLine key={checkKey(check, i)} check={check} repository={repository} />
                  ))}
                </ul>
              )}
            </div>
          )}
          {checks.truncated && <p>Showing {items.length} checks. More are available.</p>}
        </div>
      )}
    </Row>
  );
}

function Review({ pull, asked }: { pull: ForgePullRequest; asked: boolean }) {
  if (pull.state === "merged" || pull.state === "closed") return null;
  const standing = new Map<string, string>();
  for (const review of pull.reviews.toSorted((a, b) => a.submittedAt - b.submittedAt))
    if (review.state !== "commented") standing.set(review.author?.login ?? "ghost", review.state);
  const by = (state: string) =>
    [...standing].filter(([, s]) => s === state).map(([login]) => login);
  const approvers = by("approved");
  const requesters = by("changes-requested");
  const changes = pull.review === "changes-requested";
  const title = asked
    ? "Your review is requested"
    : pull.review === "approved"
      ? "Approved"
      : changes
        ? "Changes requested"
        : pull.review === "required"
          ? "Review required"
          : null;
  if (!title) return null;
  return (
    <Row
      icon={
        pull.review === "approved" && !asked ? (
          <CircleCheck aria-hidden className={checkTones.passed} />
        ) : changes ? (
          <CircleX aria-hidden className={checkTones.failed} />
        ) : (
          <NeedsYou aria-hidden className="text-appr-badge-fg" />
        )
      }
      title={title}
      detail={<Revealed controls text={reviewDetail(changes, approvers, requesters)} />}
    />
  );
}

function reviewDetail(changes: boolean, approvers: string[], requesters: string[]) {
  const approved = approvers.length ? "Approved by " + approvers.join(", ") : null;
  if (!changes) return approved ?? "No one has approved yet";
  const asked = requesters.length
    ? "Changes asked for by " + requesters.join(", ")
    : "A reviewer asked for changes";
  return approved ? asked + ". " + approved : asked;
}

const mergeTexts: Record<ForgePullRequest["mergeable"], [string, string]> = {
  clean: ["Ready to merge", "Nothing blocks merging"],
  unstable: ["Ready to merge", "Some checks did not pass, but they are not required"],
  behind: ["Behind the base branch", "Update the branch before merging"],
  blocked: ["Merging is blocked", "Needs the required approvals and passing checks"],
  conflicting: ["Has conflicts", "Resolve the conflicts with the base branch first"],
  draft: ["Still a draft", "Mark it ready for review before merging"],
  unknown: ["Checking whether it can merge", "GitHub has not answered yet"],
};

function Merging({ pull }: { pull: ForgePullRequest }) {
  if (pull.state === "closed") return null;
  if (pull.state === "merged")
    return <Row icon={<GitMerge aria-hidden className="text-github-merged" />} title="Merged" />;
  const allowed = pull.mergeable === "clean" || pull.mergeable === "unstable";
  const caveats = allowed ? mergeCaveats(pull) : [];
  const [title, detail] = caveats.length
    ? ["Can be merged", caveats.join(". ")]
    : mergeTexts[pull.mergeable];
  const ready = allowed && !caveats.length;
  const bad = pull.mergeable === "conflicting";
  return (
    <Row
      icon={
        ready ? (
          <CircleCheck aria-hidden className={checkTones.passed} />
        ) : bad ? (
          <CircleX aria-hidden className={checkTones.failed} />
        ) : (
          <CircleDashed aria-hidden className="text-muted" />
        )
      }
      title={title}
      detail={pull.autoMerge ? detail + ". Automatic merging is on." : detail}
    />
  );
}

export function StatusCard({
  pull,
  repository,
  login,
}: {
  pull: ForgePullRequest;
  repository: string;
  login?: string;
}) {
  const asked = !!login && pull.requestedReviewers.some((r) => r.login === login);
  return (
    <div
      aria-label="Status"
      role="group"
      className="flex flex-col divide-y divide-line rounded-lg border border-line bg-surface"
    >
      <Checks checks={pull.checks} repository={repository} />
      <Review pull={pull} asked={asked} />
      <Merging pull={pull} />
    </div>
  );
}
