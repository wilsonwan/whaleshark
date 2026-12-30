import type { BackgroundEnd, BackgroundWork, SubagentStop } from "./adapter.ts";
import type { TextCleaner } from "./clean-text.ts";
import { boundedId } from "./claude-code-tasks.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";

type Fields = Readonly<Record<string, unknown>>;

interface Work extends BackgroundWork {
  /** The task's id in Claude Code. */
  task: string;
  run?: string;
  ended?: () => void;
}

/** What `task_started` tells of a task, which may come after the task joined the list. */
interface Known {
  run?: string;
  tool?: string;
  parent?: string;
}

export interface BackgroundSink {
  report(list: readonly BackgroundWork[]): void;
  clean: TextCleaner;
  clock?: SessionClock;
  /** The command of a Bash call of the running turn. */
  command(tool: string): string | undefined;
  /** The key of the item of a subagent's task. */
  subagent(task: string, run?: string): string | undefined;
}

const maxText = 200;
const maxRunning = 24;
const maxEnded = 8;
const maxKnown = 256;
const stopMs = 10_000;

/** Every end that Claude Code names: `task_updated` says `killed` where `task_notification` says `stopped`. */
const ends: Readonly<Record<string, BackgroundEnd>> = {
  completed: "done",
  failed: "failed",
  killed: "stopped",
  stopped: "stopped",
};

const kinds: Readonly<Record<string, BackgroundWork["kind"]>> = {
  local_bash: "command",
  local_agent: "subagent",
};

const failedStop: SubagentStop = { outcome: "failed", text: "Claude Code could not stop it" };

const isObject = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const sameRun = (a?: string, b?: string) => a === undefined || b === undefined || a === b;

/** What Claude Code runs in the background, as its `background_tasks_changed` lists it. */
export class ClaudeCodeBackground {
  readonly #sink: BackgroundSink;
  readonly #clock: SessionClock;
  #works: Work[] = [];
  #running = new Map<string, string | undefined>();
  #noneRuns: (() => void) | undefined;
  #known = new Map<string, Known>();
  #ends = new Map<Work, BackgroundEnd>();
  #lastEnded: Work | undefined;
  #serial = 0;

  constructor(sink: BackgroundSink) {
    this.#sink = sink;
    this.#clock = sink.clock ?? systemSessionClock;
  }

  get running(): boolean {
    return this.#running.size > 0;
  }

  /** Whether the agent with this id works in the background, or for one that does. */
  has(agent: string): boolean {
    const seen = new Set<string>();
    for (let id: string | undefined = agent; id !== undefined && !seen.has(id);) {
      if (this.#running.has(id)) return true;
      seen.add(id);
      id = this.#known.get(id)?.parent;
    }
    return false;
  }

  /** What ended last since this was last asked, so that a turn it causes can say so. */
  takeLastEnded(): BackgroundWork | undefined {
    const last = this.#lastEnded;
    this.#lastEnded = undefined;
    return last && listed(last);
  }

  message(message: Fields): void {
    if (message.subtype === "background_tasks_changed") return this.#replace(message.tasks);
    const id = boundedId(message.task_id);
    const run = boundedId(message.run_id);
    if (id === undefined || (message.run_id !== undefined && !run)) return;
    if (message.subtype === "task_started") return this.#started(id, run, message);
    const { patch } = message;
    const status = isObject(patch) ? patch.status : message.status;
    const how = typeof status === "string" && Object.hasOwn(ends, status) && ends[status];
    if (!how) return;
    const work = this.#runningTask(id);
    if (work && sameRun(work.run, run)) this.#ends.set(work, how);
  }

  #started(id: string, run: string | undefined, message: Fields): void {
    const previous = this.#known.get(id)?.run;
    if (run && previous && run < previous) return;
    const known = {
      run,
      tool: boundedId(message.tool_use_id),
      parent: boundedId(message.parent_task_id),
    };
    this.#known.delete(id);
    this.#known.set(id, known);
    const [oldest] = this.#known.keys();
    if (this.#known.size > maxKnown && oldest !== undefined) this.#known.delete(oldest);
    const work = this.#runningTask(id);
    if (!work || !sameRun(work.run, run)) return;
    work.run ??= run;
    this.#running.set(id, work.run);
    const text = this.#commandOf(id, work.run) ?? work.text;
    const subagent = work.kind === "subagent" ? this.#sink.subagent(id, work.run) : undefined;
    if (text === work.text && subagent === work.subagent) return;
    Object.assign(work, { text, ...(subagent !== undefined && { subagent }) });
    this.#report();
  }

  #commandOf(id: string, run?: string): string | undefined {
    const known = this.#known.get(id);
    if (!sameRun(known?.run, run)) return;
    const tool = known?.tool;
    const command = tool === undefined ? undefined : this.#sink.command(tool);
    return command && this.#sink.clean.line(command, maxText);
  }

  #replace(tasks: unknown): void {
    if (!Array.isArray(tasks)) return;
    const live = (tasks as unknown[]).filter(isObject).filter((task) => task.ambient !== true);
    const ids = new Map<string, string | undefined>();
    for (const task of live) {
      const id = boundedId(task.task_id);
      if (id === undefined) continue;
      const previous = this.#running.get(id);
      const run = boundedId(task.run_id);
      // Run ids sort in opening order. An older one dates the entire replacement list.
      if (previous && run && run < previous) return;
      ids.set(id, run ?? previous);
    }
    this.#running = ids;
    if (!this.running) this.#noneRuns?.();
    const now = this.#clock.now();
    let changed = false;
    const listed = (work: Work) => ids.has(work.task) && sameRun(work.run, ids.get(work.task));
    for (const work of this.#works) {
      if (!work.end && !listed(work) && !this.#ends.has(work)) this.#ends.set(work, "stopped");
    }
    for (const [work, how] of this.#ends) {
      if (work.end || listed(work)) continue;
      work.end = { at: now, how };
      this.#lastEnded = work;
      changed = true;
      work.ended?.();
    }
    for (const task of live) changed = this.#track(task, now) || changed;
    if (!changed) return;
    const ended = [...this.#ends.keys()].filter((work) => work.end);
    for (const work of ended.slice(0, -maxEnded)) this.#ends.delete(work);
    this.#works = this.#works.filter((work) => !work.end || this.#ends.has(work));
    this.#report();
  }

  #track(task: Fields, now: number): boolean {
    const id = boundedId(task.task_id);
    if (id === undefined) return false;
    const run = boundedId(task.run_id);
    const current = this.#runningTask(id);
    if (current) {
      current.run ??= run;
      return false;
    }
    if (this.#works.filter((work) => !work.end).length >= maxRunning) return false;
    const { start_time: start, task_type: type, description } = task;
    const kind = (typeof type === "string" && Object.hasOwn(kinds, type) && kinds[type]) || "other";
    const name = typeof description === "string" ? description : "";
    const subagent = kind === "subagent" ? this.#sink.subagent(id, run) : undefined;
    this.#works.push({
      key: `background/${++this.#serial}`,
      task: id,
      run,
      kind,
      text: this.#commandOf(id, run) ?? (this.#sink.clean.line(name, maxText) || unnamed[kind]),
      since: typeof start === "number" && start > 0 && start <= now ? Math.floor(start) : now,
      ...(subagent !== undefined && { subagent }),
    });
    return true;
  }

  #runningTask(id: string): Work | undefined {
    return this.#works.find((work) => work.task === id && !work.end);
  }

  #report(): void {
    this.#sink.report(this.#works.map(listed));
  }

  async stop(key: string, request: (task: string) => Promise<void>): Promise<SubagentStop> {
    const work = this.#works.find((one) => one.key === key && !one.end);
    if (!work) return failedStop;
    const how = await this.#end(work, request, stopMs);
    return how === "stopped" ? { outcome: "stopped" } : failedStop;
  }

  /** Stops all of it. Resolves to whether nothing of it is left after `ms`. */
  async stopAll(request: (task: string) => Promise<void>, ms: number): Promise<boolean> {
    if (!this.running) return true;
    await new Promise<void>((resolve) => {
      const finish = () => {
        this.#clock.clearTimeout(timer);
        if (this.#noneRuns === finish) this.#noneRuns = undefined;
        resolve();
      };
      const timer = this.#clock.setTimeout(finish, ms);
      this.#noneRuns = finish;
      for (const id of this.#running.keys()) request(id).catch(() => undefined);
    });
    return !this.running;
  }

  /** Undefined when Claude Code did not say within `ms` that it ended. */
  #end(work: Work, request: (task: string) => Promise<void>, ms: number) {
    return new Promise<BackgroundEnd | undefined>((resolve) => {
      const before = work.ended;
      const finish = () => {
        this.#clock.clearTimeout(timer);
        resolve(work.end?.how);
      };
      const timer = this.#clock.setTimeout(finish, ms);
      work.ended = () => {
        before?.();
        finish();
      };
      request(work.task).catch(finish);
    });
  }

  /** Lets go of everyone who waits for an end, when no message can come any more. */
  close(): void {
    this.#noneRuns?.();
    for (const work of this.#works) work.ended?.();
  }
}

const unnamed: Record<BackgroundWork["kind"], string> = {
  command: "A command",
  subagent: "A subagent",
  other: "A task",
};

function listed({ key, kind, text, since, subagent, end }: Work): BackgroundWork {
  return {
    key,
    kind,
    text,
    since,
    ...(subagent !== undefined && { subagent }),
    ...(end && { end }),
  };
}
