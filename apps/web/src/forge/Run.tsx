import type { ForgeJob, ForgeRun } from "@whaleshark/protocol";
import { githubAddress } from "../git/publish";
import { plainText } from "../git/paths";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { date, resultTone } from "./Rows";
import { Log } from "./Log";

function task(value: ForgeJob | ForgeJob["steps"][number]) {
  return [
    value.name,
    value.status,
    value.result,
    value.startedAt !== null && "Started " + date(value.startedAt),
    value.completedAt !== null && "Finished " + date(value.completedAt),
  ]
    .filter(Boolean)
    .join(" · ");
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
      <p className="text-small text-muted">
        Attempt {run.attempt} · <Revealed controls text={run.headCommit} />{" "}
        {run.startedAt !== null && " · Started " + date(run.startedAt)} · Updated{" "}
        {date(run.updatedAt)}
      </p>

      {run.jobsMore > 0 && <p>{run.jobsMore} more jobs omitted.</p>}
      <div className="flex flex-col divide-y divide-line rounded-lg border border-line bg-surface">
        {jobs.map((j) => {
          const url = githubAddress(j.url);
          return (
            <section key={j.id} className="action-row px-3 py-2">
              <details open={j.result === "failed" || j.result === "timed-out"} className="group">
                <summary
                  className={
                    "cursor-pointer text-small font-medium marker:text-muted " +
                    resultTone(j.result)
                  }
                >
                  <Revealed controls text={task(j)} />
                </summary>
                <div className="mt-2 flex flex-col gap-1.5 pl-4">
                  <div className="flex flex-wrap gap-2">
                    <Button
                      className="row-action"
                      aria-label={"Open log of " + plainText(j.name)}
                      onClick={() => selectJob(j.id)}
                    >
                      Open log
                    </Button>
                    {url && (
                      <a
                        className="row-action ml-2 underline"
                        href={url}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Open job on GitHub
                      </a>
                    )}
                  </div>
                  {j.steps.map((step) => (
                    <p key={step.number} className={"text-small " + resultTone(step.result)}>
                      {step.number}. <Revealed controls text={task(step)} />
                    </p>
                  ))}
                  {j.stepsMore > 0 && <p>{j.stepsMore} more steps omitted.</p>}
                </div>
              </details>
            </section>
          );
        })}
      </div>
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
