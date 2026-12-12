import type { ForgeJob, ForgeRun, ForgeStep, Result } from "@whaleshark/protocol";

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

function itemBytes(value: unknown, length: number, more: number) {
  return bytes(value) + (length ? 1 : 0) + String(more - 1).length - String(more).length;
}

export class RunSize {
  #run: ForgeRun;
  #remaining: number;
  #headerSpace: number;
  #lastStep = -1;
  #full = false;

  constructor(repository: Result<"forge.run">["repository"], run: ForgeRun) {
    this.#run = run;
    this.#remaining = 2 * 1024 * 1024 - 1 - bytes({ repository, run });
    this.#headerSpace = this.#remaining;
  }

  startPage(total: number) {
    const run = this.#run;
    const more = total - run.jobs.length;
    const cost = String(more).length - String(run.jobsMore).length;
    run.jobsMore = more;
    this.#reserve(cost);
    if (this.#remaining >= 0) return true;
    run.jobs.pop();
    run.jobsMore++;
    return false;
  }

  #reserve(cost: number) {
    const run = this.#run;
    this.#headerSpace -= cost;
    while (cost > this.#remaining && this.#lastStep >= 0) {
      const previous = run.jobs[this.#lastStep];
      const removed = previous.steps.pop()!;
      previous.stepsMore++;
      this.#remaining += itemBytes(removed, previous.steps.length, previous.stepsMore);
      this.#full = true;
      while (this.#lastStep >= 0 && !run.jobs[this.#lastStep].steps.length) this.#lastStep--;
    }
    this.#remaining -= cost;
  }

  addJob(job: ForgeJob) {
    const run = this.#run;
    const cost = itemBytes(job, run.jobs.length, run.jobsMore);
    if (cost > this.#headerSpace) return false;
    this.#reserve(cost);
    run.jobs.push(job);
    run.jobsMore--;
    return true;
  }

  addStep(job: ForgeJob, step: ForgeStep) {
    if (this.#full) return false;
    const cost = itemBytes(step, job.steps.length, job.stepsMore);
    if (cost > this.#remaining) {
      this.#full = true;
      return false;
    }
    this.#remaining -= cost;
    job.steps.push(step);
    job.stepsMore--;
    this.#lastStep = this.#run.jobs.length - 1;
    return true;
  }
}
