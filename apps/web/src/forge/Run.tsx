import type { ForgeJob, ForgeRun } from "@whaleshark/protocol";
import { githubAddress } from "../git/publish";
import { plainText } from "../git/paths";
import { useState } from "react";
import {
  ChevronDown,
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleX,
  Clock,
  ExternalLink,
} from "lucide-react";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import { Ago, elapsed, resultTone } from "./Rows";
import { CommitHash } from "./ItemDetails";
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
function JobRow({ job: j, selectJob }: { job: ForgeJob; selectJob: (id: string) => void }) {
  const failing = j.result === "failed" || j.result === "timed-out";
  const [open, setOpen] = useState(failing);
  const url = githubAddress(j.url);
  const took = elapsed(j.startedAt, j.completedAt);
  return (
    <li data-job={j.id} className="flex flex-col gap-1.5 px-3 py-2">
      <div className="flex min-w-0 items-center gap-2 text-small">
        <StateIcon value={j} />
        <span className="min-w-0 flex-1 truncate font-medium">
          <Revealed controls text={j.name} />
        </span>
        {took ? (
          <span className="shrink-0 text-muted">{took}</span>
        ) : (
          j.startedAt !== null && (
            <span className="shrink-0 text-muted">
              <Ago prefix="started" time={j.startedAt} />
            </span>
          )
        )}
        <Button aria-label={"Open log of " + plainText(j.name)} onClick={() => selectJob(j.id)}>
          Open log
        </Button>
        {url && (
          <a
            className="shrink-0 text-muted hover:text-primary"
            href={url}
            target="_blank"
            rel="noreferrer"
            aria-label="Open job on GitHub"
            title="Open job on GitHub"
          >
            <ExternalLink aria-hidden className="size-3.5" />
          </a>
        )}
        {(j.steps.length > 0 || j.stepsMore > 0) && (
          <IconButton
            label={open ? "Hide steps" : "Show steps"}
            icon={<ChevronDown className={open ? "rotate-180" : undefined} />}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          />
        )}
      </div>
      {open && (
        <ul data-steps="" className="flex flex-col gap-1 pl-5.5">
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
    </li>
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
  selectJob: (id: string) => void;
  revision: number;
}) {
  const jobs = run.jobs;
  const selected = jobs.find((j) => j.id === job);
  return (
    <>
      <p className="flex flex-wrap items-center gap-x-1.5 text-small text-muted">
        <span>Attempt {run.attempt}</span>
        <span aria-hidden>·</span>
        <CommitHash id={run.headCommit} />
        {run.startedAt !== null && (
          <>
            <span aria-hidden>·</span>
            <Ago prefix="Started" time={run.startedAt} />
          </>
        )}
        <span aria-hidden>·</span>
        <Ago prefix="Updated" time={run.updatedAt} />
      </p>

      {run.jobsMore > 0 && <p>{run.jobsMore} more jobs omitted.</p>}
      <ul
        aria-label="Jobs"
        className="flex flex-col divide-y divide-line rounded-lg border border-line bg-surface"
      >
        {jobs.map((j) => (
          <JobRow key={j.id} job={j} selectJob={selectJob} />
        ))}
      </ul>
      {job && !selected && (
        <p>
          Job <Revealed controls text={job} /> is not listed in the latest attempt.
        </p>
      )}
      {job && (
        <Log
          key={JSON.stringify([run.headCommit, run.attempt, job])}
          job={job}
          name={selected?.name ?? job}
          revision={revision}
        />
      )}
    </>
  );
}
