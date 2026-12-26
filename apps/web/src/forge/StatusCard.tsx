import type { ForgePullRequest } from "@whaleshark/protocol";
import {
  ChevronDown,
  ChevronUp,
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleX,
  Clock,
  GitMerge,
} from "lucide-react";
import { useContext, useEffect, useState, type ReactNode } from "react";
import { githubAddress } from "../git/publish";
import { showView } from "../history/history";
import { states } from "../sessions";
import { agoText } from "../sessions";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import { ItemEdits } from "./ItemFrame";
import { listFor } from "./navigation";
import { useForge } from "./reads";
import { date, elapsed, resultTone } from "./Rows";
import { PullTools } from "./PullActions";
import { asksYou, isReady, mergeBlockers, mergeCaveats, waitingFor } from "./row-words";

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
  wrap,
  children,
}: {
  icon: ReactNode;
  title: string;
  detail?: ReactNode;
  after?: ReactNode;
  wrap?: boolean;
  children?: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-2 px-4 py-2.5">
      <div className={wrap ? "flex flex-wrap items-center gap-3" : "flex items-center gap-3"}>
        <span className="shrink-0 [&_svg]:size-4">{icon}</span>
        <div className={wrap ? "flex-auto basis-40" : "min-w-0 flex-1"}>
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
  const held = check.result === "needs-action";
  const approvalRun = check.approvalRun ?? check.run;
  const Icon = held ? NeedsYou : checkIcons[check.state];
  const href = githubAddress(check.url);
  const took = elapsed(check.startedAt, check.completedAt);
  return (
    <li className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 items-center gap-2 text-small">
        <Icon
          aria-label={held ? "Waits for your yes" : check.state}
          className={"size-3.5 shrink-0 " + (held ? "text-appr-badge-fg" : checkTones[check.state])}
        />
        <span className="min-w-0 flex-1 truncate">
          <Revealed controls text={check.name} />
        </span>
        {held && <span className="text-appr-badge-fg">Waits for your yes</span>}
        {!held && took && <span className="shrink-0 text-muted">{took}</span>}
        {held && approvalRun ? (
          <Button
            size="small"
            variant="quiet"
            onClick={() => showView({ ...listFor(view, "runs"), repository, item: approvalRun })}
          >
            Open run
          </Button>
        ) : check.run && check.job ? (
          <Button
            size="small"
            variant="quiet"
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
        {!held && check.state === "failed" && check.run && rerunFailed && (
          <Button
            size="small"
            variant="quiet"
            aria-label={"Rerun failed jobs of " + check.name}
            disabled={disabled}
            onClick={() => rerunFailed(check.run!)}
          >
            Rerun failed
          </Button>
        )}
      </div>
      {!held && check.state === "failed" && check.job && <Excerpt job={check.job} />}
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
      className="ml-5.5 max-h-48 overflow-auto rounded-row bg-fill-strong px-3 py-2 font-code text-code"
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
  fix,
}: {
  checks: ForgePullRequest["checks"];
  repository: string;
  fix?: () => void;
}) {
  const { passed, failed: unsuccessful, pending, skipped } = checks.counts;
  const held = checks.held ?? checks.items.filter((c) => c.result === "needs-action").length;
  const failed = Math.max(0, unsuccessful - held);
  const total = passed + unsuccessful + pending + skipped;
  const [open, setOpen] = useState(unsuccessful > 0);
  const [showPassed, setShowPassed] = useState(false);
  if (!total && !checks.items.length) return null;
  const items = checks.items.slice(0, 100);
  const loud = items.filter((c) => c.state === "failed" || c.state === "pending");
  const quiet = items.filter((c) => c.state === "passed" || c.state === "skipped");
  const finished = items.every((c) => c.completedAt) && items.length > 0;
  const last = Math.max(...items.map((c) => c.completedAt ?? 0));
  const title = failed
    ? total === 1
      ? "1 check failed"
      : `${failed} of ${total} checks failed`
    : held
      ? "Waits for your yes"
      : pending
        ? `${pending} of ${total} checks running`
        : total === 1
          ? "1 check passed"
          : `All ${total} checks passed`;
  const Icon = failed ? CircleX : held ? NeedsYou : pending ? CircleDot : CircleCheck;
  const tone = failed
    ? checkTones.failed
    : held
      ? "text-appr-badge-fg"
      : pending
        ? checkTones.pending
        : checkTones.passed;
  return (
    <Row
      icon={<Icon aria-hidden className={tone} />}
      title={title}
      detail={
        !held && finished && last > 0 ? (
          <span title={date(last)}>Finished {agoText(last, Date.now())}</span>
        ) : undefined
      }
      after={
        <>
          {failed > 0 && fix && (
            <Button size="small" onClick={fix}>
              Fix with an agent
            </Button>
          )}
          <IconButton
            label={open ? "Hide checks" : "Show checks"}
            aria-expanded={open}
            icon={open ? <ChevronUp /> : <ChevronDown />}
            onClick={() => setOpen(!open)}
          />
        </>
      }
    >
      {open && (
        <div className="flex flex-col gap-2 pl-7">
          <p className="flex gap-2 text-small text-muted">
            {passed > 0 && <span className={checkTones.passed}>{passed} passed</span>}
            {failed > 0 && <span className={checkTones.failed}>{failed} failed</span>}
            {held > 0 && <span className="text-appr-badge-fg">{held} waiting</span>}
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
          : pull.reviews.length
            ? "No one has approved this yet"
            : "No one has reviewed this yet";
  return (
    <Row
      icon={
        pull.review === "approved" && !asked ? (
          <CircleCheck aria-hidden className={checkTones.passed} />
        ) : changes ? (
          <CircleX aria-hidden className={checkTones.failed} />
        ) : asked || pull.review ? (
          <NeedsYou aria-hidden className="text-appr-badge-fg" />
        ) : (
          <Clock aria-hidden className="text-muted" />
        )
      }
      title={title}
      detail={
        asked || pull.review ? (
          <Revealed controls text={reviewDetail(changes, approvers, requesters)} />
        ) : (
          "GitHub does not ask for a review"
        )
      }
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
  clean: ["Ready to merge", "Nothing blocks it"],
  unstable: ["Ready to merge", "Some checks did not pass, but they are not required"],
  behind: ["Can't be merged yet", "It is behind the base branch. Update it first"],
  blocked: ["Can't be merged yet", "The rules of the repository do not allow it yet"],
  conflicting: ["Can't be merged yet", "It has conflicts with the base branch. Resolve them first"],
  draft: ["Can't be merged yet", "It is still a draft"],
  unknown: ["Checking whether it can merge", "GitHub has not answered yet"],
};

function Merging({ pull, asked }: { pull: ForgePullRequest; asked: boolean }) {
  const step = useContext(PullTools)?.mergeStep;
  if (pull.state === "closed") return null;
  if (pull.state === "merged")
    return <Row icon={<GitMerge aria-hidden className="text-github-merged" />} title="Merged" />;
  const allowed = pull.mergeable === "clean" || pull.mergeable === "unstable";
  const below = waitingFor(pull);
  const caveats = allowed ? mergeCaveats(pull, asked) : [];
  if (allowed && below) caveats.push(`Merge #${below.number} first`);
  const blockers = pull.mergeable === "blocked" ? mergeBlockers(pull) : [];
  const [title, detail] = caveats.length
    ? ["Can be merged", caveats.join(". ")]
    : blockers.length
      ? ["Can't be merged yet", blockers.join(". ")]
      : mergeTexts[pull.mergeable];
  const ready = !below && isReady(pull, asked);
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
      wrap={!!below}
      detail={pull.autoMerge ? detail + ". Automatic merging is on." : detail}
      after={
        step && (
          <Button
            size="small"
            variant={step.primary ? "primary" : "default"}
            disabled={step.disabled}
            onClick={step.run}
          >
            {step.label}
          </Button>
        )
      }
    />
  );
}

export function StatusCard({
  pull,
  repository,
  login,
  fix,
}: {
  pull: ForgePullRequest;
  repository: string;
  login?: string;
  /** Starts a session that fixes the failed checks. */
  fix?: () => void;
}) {
  const asked = asksYou(pull, login);
  return (
    <div aria-label="Status" role="group" className="flex flex-col rounded-card bg-fill py-1.5">
      <Checks
        checks={pull.checks}
        repository={repository}
        fix={pull.state === "open" || pull.state === "draft" ? fix : undefined}
      />
      <Review pull={pull} asked={asked} />
      <Merging pull={pull} asked={asked} />
    </div>
  );
}
