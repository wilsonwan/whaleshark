import type { ForgeJob, ForgeRun } from "@whaleshark/protocol";
import { githubAddress } from "../git/publish";
import { plainText } from "../git/paths";
import type { ReactNode } from "react";
import {
  ChevronRight,
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleX,
  Clock,
  ExternalLink,
} from "lucide-react";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import { Ago, elapsed, resultTone } from "./Rows";
import { CommitHash } from "./ItemDetails";
import { DetailSection, ItemColumns } from "../ui/ItemColumns";
import { Log } from "./Log";

type Ran = ForgeJob | ForgeJob["steps"][number];
function StateIcon({ value }: { value: Ran }) {
  const state = value.result ?? value.status;
  const [Icon, tone] =
    value.result === "passed"
      ? [CircleCheck, resultTone("passed")]
      : value.result === "failed" || value.result === "timed-out"
        ? [CircleX, resultTone("failed")]
        : value.result
          ? [CircleDashed, "text-muted"]
          : value.status === "queued"
            ? [Clock, "text-muted"]
            : [CircleDot, "text-working"];
  return <Icon aria-label={state} className={"size-3.5 shrink-0 " + tone} />;
}
function JobRow({
  job: j,
  open,
  onOpen,
  log,
}: {
  job: ForgeJob;
  open: boolean;
  onOpen: () => void;
  log: ReactNode;
}) {
  const failing = j.result === "failed" || j.result === "timed-out";
  const url = githubAddress(j.url);
  const took = elapsed(j.startedAt, j.completedAt);
  const steps = (open || failing) && (j.steps.length > 0 || j.stepsMore > 0);
  return (
    <li data-job={j.id} className="flex flex-col gap-1.5">
      <div className="flex min-w-0 items-center gap-1 text-ui">
        <button
          type="button"
          aria-expanded={open}
          aria-description={(j.result ?? j.status).replaceAll("-", " ")}
          aria-label={(open ? "Close log of " : "Open log of ") + plainText(j.name)}
          className="flex min-h-10 min-w-0 flex-1 items-center gap-3 rounded-row px-3 text-left hover:bg-hover"
          onClick={onOpen}
        >
          <StateIcon value={j} />
          <span className="min-w-0 flex-1 truncate">
            <Revealed controls text={j.name} />
          </span>
          <span className="shrink-0 text-small text-muted">
            {took ?? (j.startedAt !== null && <Ago prefix="started" time={j.startedAt} />)}
          </span>
          <ChevronRight
            aria-hidden
            className={cx("size-4 shrink-0 text-muted", open && "rotate-90")}
          />
        </button>
        {url && (
          <a
            className="shrink-0 p-2 text-muted hover:text-primary"
            href={url}
            target="_blank"
            rel="noreferrer"
            aria-label="Open job on GitHub"
            title="Open job on GitHub"
          >
            <ExternalLink aria-hidden className="size-3.5" />
          </a>
        )}
      </div>
      {steps && (
        <ul data-steps="" className="flex flex-col gap-1 pr-3 pb-1 pl-9.5">
          {j.steps.map((step) => {
            const stepTook = elapsed(step.startedAt, step.completedAt);
            return (
              <li key={step.number} className="flex min-w-0 items-center gap-2 text-small">
                <StateIcon value={step} />
                <span className="min-w-0 flex-1 truncate">
                  {step.number}. <Revealed controls text={step.name} />
                </span>
                {stepTook && <span className="shrink-0 text-muted">{stepTook}</span>}
              </li>
            );
          })}
          {j.stepsMore > 0 && (
            <li className="text-small text-muted">{j.stepsMore} more steps omitted.</li>
          )}
        </ul>
      )}
      {open && <div className="min-w-0 pr-3 pb-3 pl-9.5">{log}</div>}
    </li>
  );
}
function Fact({ title, children }: { title: string; children: ReactNode }) {
  return (
    <DetailSection title={title}>
      <span className="text-small">{children}</span>
    </DetailSection>
  );
}
export function Run({
  run,
  job,
  selectJob,
  revision,
}: {
  run: ForgeRun;
  job?: string;
  selectJob: (id: string | undefined) => void;
  revision: number;
}) {
  const { jobs, approval } = run;
  const selected = jobs.find((j) => j.id === job);
  const log = job && (
    <Log
      key={JSON.stringify([run.headCommit, run.attempt, job])}
      job={job}
      name={selected?.name ?? job}
      revision={revision}
    />
  );
  return (
    <ItemColumns
      main={
        <>
          {approval && (
            <>
              <DetailSection title={"PR #" + approval.number}>
                <p>
                  <Revealed controls text={"@" + approval.login + " · " + approval.fork} />
                </p>
              </DetailSection>
              <DetailSection title="Changes in .github" empty={!approval.files.length}>
                {approval.files.map((file) => (
                  <code key={file} className="text-small wrap-anywhere">
                    <Revealed controls text={file} />
                  </code>
                ))}
              </DetailSection>
            </>
          )}
          {run.jobsMore > 0 && <p>{run.jobsMore} more jobs omitted.</p>}
          <ul aria-label="Jobs" className="flex flex-col gap-1">
            {jobs.map((j) => (
              <JobRow
                key={j.id}
                job={j}
                open={j.id === job}
                onOpen={() => selectJob(j.id === job ? undefined : j.id)}
                log={log}
              />
            ))}
          </ul>
          {job && !selected && (
            <>
              <p>
                Job <Revealed controls text={job} /> is not listed in the latest attempt.
              </p>
              {log}
            </>
          )}
        </>
      }
      aside={
        <>
          <Fact title="Event">
            <Revealed controls text={run.event} />
          </Fact>
          <Fact title="Attempt">{run.attempt}</Fact>
          <DetailSection title="Commit">
            <CommitHash id={run.headCommit} />
          </DetailSection>
          {run.startedAt !== null && (
            <Fact title="Started">
              <Ago time={run.startedAt} />
            </Fact>
          )}
          <Fact title="Updated">
            <Ago time={run.updatedAt} />
          </Fact>
        </>
      }
    />
  );
}
