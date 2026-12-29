import type { DatabaseSync } from "node:sqlite";
import type { EventData, Terminal } from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";
import type { Sessions } from "../sessions.ts";
import type { Terminals } from "./terminals.ts";

interface Job {
  id: string;
  session: string;
  name: string;
  created: number;
  state: "running" | "exited" | "lost" | "closed";
  ended: number | null;
  code: number | null;
  signal: string | null;
  output: string | null;
  removed: number;
  closed: number;
  told: number;
  suppressed: number;
}

interface Options {
  db: DatabaseSync;
  sessions: Pick<
    Sessions,
    "retainJobSecrets" | "releaseJobSecrets" | "isArchived" | "scrubJob" | "reportJob" | "jobNotice"
  >;
  terminals: Terminals;
  now: () => number;
  fail: (error: unknown) => void;
}

export function jobTail(text: string) {
  const bytes = Buffer.from(text);
  let start = Math.max(0, bytes.length - 8192);
  while (start < bytes.length && (bytes[start] & 0xc0) === 0x80) start++;
  return bytes.toString("utf8", start);
}

function outcome(job: Job) {
  const result = job.removed
    ? "was closed for worktree removal"
    : job.state === "lost"
      ? "was lost with its terminal host"
      : job.state === "closed"
        ? "was closed"
        : job.signal
          ? "ended with signal " + job.signal
          : "ended with exit code " + job.code;
  const duration = Math.max(0, job.ended! - job.created) / 1000;
  return `The job "${job.name}" in terminal ${job.id} ${result} after ${duration}s.`;
}

export function jobMessage(summary: string, output: string | null) {
  if (output === null) return summary + " Output unavailable.";
  let length = 3;
  for (const match of output.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1);
  const fence = "`".repeat(length);
  return summary + " Its last lines:\n" + fence + "text\n" + output + "\n" + fence;
}

export function jobExit(job: Job) {
  return job.state === "exited" ? { code: job.code, signal: job.signal } : undefined;
}

/** Whether a job of the session still runs, or its end is still to be told to the agent. */
export const awaitsJob = (db: DatabaseSync, session: string): boolean =>
  db
    .prepare("SELECT 1 FROM terminal_jobs WHERE session=? AND told=0 AND suppressed=0 LIMIT 1")
    .get(session) !== undefined;

export class TerminalJobs {
  #options: Options;
  #db: DatabaseSync;
  #unavailable = new Set<string>();
  #stopped = false;
  #recording = new Map<string, Promise<void>>();
  #sending = new Map<string, Promise<void>>();
  #recovering = true;

  constructor(options: Options) {
    this.#options = options;
    this.#db = options.db;
    for (const { id } of this.#db
      .prepare("SELECT id FROM terminal_jobs WHERE had_secret=1 AND closed=0")
      .all())
      this.#unavailable.add(String(id));
    const { terminals, fail } = options;
    terminals.jobs = this;
    terminals.watch((name, data) => {
      if (name !== "terminals.changed") return;
      const { terminal } = data as EventData<"terminals.changed">;
      if (terminal.job && terminal.state === "exited") void this.#record(terminal, false);
    });
    terminals
      .settled()
      .then(() => this.reconcile())
      .catch(fail);
  }

  get ready() {
    return !this.#recovering;
  }

  stop() {
    this.#stopped = true;
  }

  name(session: string, name: string) {
    return Array.from(this.#options.sessions.scrubJob(session, name)).slice(0, 60).join("");
  }

  track(terminal: Terminal) {
    const {
      job,
      id,
      target: { session },
      createdAt,
    } = terminal;
    if (!job || !session) return;
    terminal.job = this.name(session, this.#get(id)?.name ?? job);
    const held = this.#options.sessions.retainJobSecrets(session);
    this.#db
      .prepare(
        "INSERT OR IGNORE INTO terminal_jobs(id,session,name,created,had_secret,suppressed) SELECT ?,id,?,?,?,archived_at IS NOT NULL FROM sessions WHERE id=?",
      )
      .run(id, terminal.job, createdAt, Number(held), session);
  }

  secretGiven(session: string) {
    const { sessions } = this.#options;
    const update = this.#db.prepare(
      "UPDATE terminal_jobs SET name=?,output=?,had_secret=1 WHERE id=?",
    );
    for (const row of this.#db
      .prepare("SELECT id,name,output FROM terminal_jobs WHERE session=? AND (closed=0 OR told=0)")
      .all(session)) {
      const output =
        row.output === null ? null : jobTail(sessions.scrubJob(session, String(row.output)));
      update.run(this.name(session, String(row.name)), output, row.id);
    }
    for (const row of this.#db
      .prepare("SELECT id,text FROM queue_entries WHERE session_id=? AND job_id IS NOT NULL")
      .all(session)) {
      this.#db
        .prepare("UPDATE queue_entries SET text=? WHERE session_id=? AND id=?")
        .run(sessions.scrubJob(session, String(row.text)), session, row.id);
    }
  }

  screen(id: string, session: string, lines: string[]) {
    if (this.unavailable(id)) return [];
    return this.#options.sessions.scrubJob(session, lines.join("\n")).split("\n");
  }

  unavailable(id: string) {
    return this.#unavailable.has(id);
  }

  cancel(id: string) {
    this.#db.prepare("UPDATE terminal_jobs SET suppressed=1 WHERE id=? AND told=0").run(id);
  }

  archive(session: string) {
    this.#db
      .prepare("UPDATE terminal_jobs SET suppressed=1 WHERE session=? AND told=0")
      .run(session);
    this.#prune(session);
  }

  reconcile() {
    if (this.#stopped || !this.#db.isOpen) return;
    this.#recovering = true;
    const terminals = this.#options.terminals.list().filter((t) => t.job);
    for (const terminal of terminals) {
      this.track(terminal);
      const job = this.#get(terminal.id);
      if (job?.state === "closed")
        void this.#options.terminals.close(terminal.id).catch(this.#options.fail);
      else if (terminal.state !== "running") void this.#record(terminal, false);
    }
    const open = new Set(terminals.map((t) => t.id));
    for (const row of this.#db.prepare("SELECT id FROM terminal_jobs WHERE closed=0").all()) {
      const id = String(row.id);
      if (open.has(id)) continue;
      this.#db
        .prepare("UPDATE terminal_jobs SET state='lost', ended=? WHERE id=? AND ended IS NULL")
        .run(this.#options.now(), id);
      this.closed(id);
    }
    void Promise.all(this.#recording.values())
      .then(() => {
        if (this.#stopped || !this.#db.isOpen) return;
        this.#recovering = false;
        for (const job of this.#db
          .prepare(
            "SELECT * FROM terminal_jobs WHERE ended IS NOT NULL AND told=0 AND suppressed=0 ORDER BY ended,id",
          )
          .all() as unknown as Job[])
          this.#schedule(job);
      })
      .catch(this.#options.fail);
  }

  beforeClose(terminal: Terminal, removal: boolean) {
    return this.#record(terminal, removal);
  }

  #record(terminal: Terminal, removal: boolean) {
    const { id, state, exit } = terminal;
    const { terminals, now, fail } = this.#options;
    const ended = terminals.exitedAt(id) ?? now();
    const session = terminal.target.session!;
    const previous = this.#recording.get(session) ?? Promise.resolve();
    const work = previous.then(async () => {
      if (this.#stopped) return;
      const job = this.#get(id);
      if (!job || job.session !== session || job.ended !== null) return;
      let output: string | null = null;
      if (state !== "lost" && !this.unavailable(id)) {
        const screen = await terminals.read(id, 50).catch(() => undefined);
        if (this.#stopped) return;
        if (screen)
          output = jobTail(this.#options.sessions.scrubJob(session, screen.lines.join("\n")));
      }
      this.#db
        .prepare(
          "UPDATE terminal_jobs SET state=?,ended=?,code=?,signal=?,output=?,removed=? WHERE id=? AND ended IS NULL",
        )
        .run(
          state === "running" ? "closed" : state,
          ended,
          exit?.code ?? null,
          exit?.signal ?? null,
          output,
          Number(removal && state === "running"),
          id,
        );
      if (!this.#recovering) this.#schedule(this.#get(id)!);
    });
    const done = work.catch(fail).finally(() => {
      if (this.#recording.get(session) === done) this.#recording.delete(session);
    });
    this.#recording.set(session, done);
    return work;
  }

  #schedule(job: Job) {
    const { session } = job;
    const previous = this.#sending.get(session) ?? Promise.resolve();
    const next = previous
      .then(() => this.#deliver(job))
      .catch(this.#options.fail)
      .finally(() => {
        if (this.#sending.get(session) === next) this.#sending.delete(session);
      });
    this.#sending.set(session, next);
  }

  async #deliver(job: Job) {
    const { sessions } = this.#options;
    const { session, id } = job;
    const pending = () =>
      !this.#stopped &&
      !!this.#db
        .prepare(
          "SELECT 1 FROM terminal_jobs WHERE id=? AND session=? AND ended IS NOT NULL AND told=0 AND suppressed=0",
        )
        .get(id, session);
    if (!pending()) return;
    if (sessions.isArchived(session)) return this.archive(session);
    const check = () => {
      if (!pending()) throw new MethodError("cancelled", "The job report is no longer pending.");
    };
    const accepted = () => {
      check();
      this.#db
        .prepare("UPDATE terminal_jobs SET told=1 WHERE id=? AND told=0 AND ended IS NOT NULL")
        .run(id);
      this.#prune(session);
    };
    const message = () => {
      const current = this.#get(id)!;
      return sessions.scrubJob(session, jobMessage(outcome(current), current.output));
    };
    if (!job.removed) {
      try {
        await sessions.reportJob(session, { id, message, check, accepted });
        return;
      } catch (error) {
        if (!(error instanceof MethodError)) throw error;
      }
    }
    if (pending() && !sessions.isArchived(session))
      sessions.jobNotice(
        session,
        `${outcome(this.#get(id)!)} Use terminal_read with terminal ${id} to read the retained lines.` +
          (job.output === null ? " Output unavailable." : ""),
        accepted,
      );
  }

  closed(id: string) {
    const job = this.#get(id);
    if (!job) return;
    this.#db.prepare("UPDATE terminal_jobs SET closed=1 WHERE id=?").run(id);
    this.#unavailable.delete(id);
    if (
      !this.#db.prepare("SELECT 1 FROM terminal_jobs WHERE session=? AND closed=0").get(job.session)
    )
      this.#options.sessions.releaseJobSecrets(job.session);
    this.#prune(job.session);
  }

  #prune(session: string) {
    this.#db
      .prepare(
        "DELETE FROM terminal_jobs WHERE id IN (SELECT id FROM terminal_jobs WHERE session=? AND closed=1 AND (told=1 OR suppressed=1) AND ended IS NOT NULL ORDER BY ended DESC,id DESC LIMIT -1 OFFSET 20)",
      )
      .run(session);
  }

  #get(id: string) {
    return this.#db.prepare("SELECT * FROM terminal_jobs WHERE id=?").get(id) as unknown as
      | Job
      | undefined;
  }

  retained(session: string, id: string) {
    const job = this.#get(id);
    if (job?.session === session && job.closed)
      return {
        ...job,
        output: job.output === null ? null : this.#options.sessions.scrubJob(session, job.output),
      };
  }

  list(session: string) {
    const rows = this.#db
      .prepare(
        "SELECT id,name,state,ended,code,signal,closed FROM terminal_jobs WHERE session=? ORDER BY closed,ended DESC,id DESC",
      )
      .all(session) as unknown as Job[];
    return rows.map((job) => ({
      id: job.id,
      job: this.name(session, job.name),
      state: job.state,
      closed: !!job.closed,
      exit: jobExit(job),
      endedAt: job.ended ?? undefined,
    }));
  }
}
