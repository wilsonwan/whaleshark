import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  errorCode,
  worktreeSetupSchema,
  worktreeSetupStopped,
  type EventData,
  type ParsedParams,
  type Result,
  type SavedCommand,
  type RepositoryDefaults,
  type Terminal,
  type WorktreeSetup,
  type WorktreeSetupStep,
} from "@whaleshark/protocol";
import { sameDefinition } from "./repository-defaults.ts";
import { MethodError } from "./method-error.ts";
import { inDurableTransaction } from "./session-store.ts";
import type { sender, SentBy, Sessions } from "./sessions.ts";
import { closeSetupTerminal, type Terminals } from "./terminals/terminals.ts";
import type { SessionClock } from "./timeline.ts";

type Source = SentBy[typeof sender];
type Permission = () => boolean;
type Action = ParsedParams<"sessions.retryWorktreeSetup">;
type Snapshot = Result<"sessions.worktreeSetup">;

type Approved = SavedCommand & { repository?: true };
interface Options {
  cleanup?: Pick<Sessions, "addNoticeWith"> & { busy: (session: string) => boolean };
  db: DatabaseSync;
  clock: Pick<SessionClock, "now">;
  log: (message: string) => void;
  unapproved?: (project: string) => RepositoryDefaults["commands"][number] | undefined;
  approved: (project: string) => Approved | undefined;
  sessions: Pick<
    Sessions,
    "worktreeOf" | "inWorktree" | "canRunWorktreeSetup" | "checkTerminalCreation"
  >;
  terminals: Pick<
    Terminals,
    "watch" | "list" | "create" | "close" | "settled" | "exitedAt" | "setupShell"
  >;
}

interface Attempt {
  worktree: string;
  session: string;
  setup: WorktreeSetup;
  commandAt: number;
  agentAt?: number;
}

const restricted = "The agent that created this worktree needs full access to run setup.";
const interrupted = "Setup was interrupted because its terminal was lost.";
const outputGone = " The setup output is no longer kept.";
const revoked =
  "No setup command is approved for this folder. Choose one in the folder’s commands first.";
const stale = () =>
  new MethodError(errorCode.conflict, "Setup changed. Check the latest attempt and try again.");

function skipped(kind: WorktreeSetupStep["kind"], reason: string): WorktreeSetupStep {
  return { kind, state: "skipped", reason };
}

function preparation(measured: WorktreeSetupStep[], retry: boolean): WorktreeSetupStep[] {
  const step = (kind: WorktreeSetupStep["kind"], reason: string) =>
    measured.find((step) => step.kind === kind) ??
    skipped(kind, retry ? "The worktree already exists." : reason);
  return [
    step("fetch", "No fetch was requested."),
    step("checkout", "No checkout was requested."),
    step("copy", "No files were configured."),
    skipped("submodules", "Submodules were not requested."),
  ];
}

function stepOf(record: Attempt, kind: "setup" | "agent") {
  return record.setup.steps.find((step) => step.kind === kind)!;
}

function elapsed(started: number, ended: number) {
  return Math.max(0, ended - started);
}

export class WorktreeSetups {
  #options: Options;
  #opening = new Map<string, { controller: AbortController; done: Promise<void> }>();
  #waiting = new Map<string, () => void>();
  #cancelling = new Set<string>();
  #unwatch: () => void;
  #stopped = false;
  #ready: Promise<void>;

  constructor(options: Options) {
    this.#options = options;
    const { db, terminals } = options;
    db.exec(`CREATE TABLE IF NOT EXISTS worktree_cache_cleanups (
      session TEXT PRIMARY KEY, worktree TEXT NOT NULL, cleanup TEXT NOT NULL
    ) STRICT`);
    db.exec(`CREATE TABLE IF NOT EXISTS worktree_setup_attempts (
      worktree TEXT NOT NULL, attempt TEXT NOT NULL, session TEXT NOT NULL,
      command_at INTEGER NOT NULL, agent_at INTEGER, snapshot TEXT NOT NULL,
      terminal TEXT, running INTEGER NOT NULL, PRIMARY KEY(worktree, attempt)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS worktree_setup_session ON worktree_setup_attempts(session);
    CREATE INDEX IF NOT EXISTS worktree_setup_terminal ON worktree_setup_attempts(terminal);`);
    const previous = db
      .prepare(
        "SELECT session, attempt, agent_at FROM worktree_setup_attempts WHERE running = 1 OR agent_at IS NOT NULL",
      )
      .all();
    this.#ready = terminals
      .settled()
      .then(() => {
        if (this.#stopped) return;
        for (const { session, attempt, agent_at: agentAt } of previous) {
          const id = String(session);
          try {
            const record = this.#latest(id);
            if (!record || record.setup.attempt !== attempt) continue;
            if (agentAt !== null && record.agentAt === agentAt) {
              const step = stepOf(record, "agent");
              step.state = "failed";
              step.reason = "The server restarted while the agent was starting.";
              delete record.agentAt;
              this.#save(record);
            }
            this.#reconcile(record);
          } catch {
            options.log(`Could not recover setup for session ${id}.`);
          }
        }
      })
      .catch(() => options.log("Could not check the setup terminals on startup."));
    this.#unwatch = terminals.watch((name, data) => {
      if (name === "terminals.changed") {
        const { terminal } = data as EventData<"terminals.changed">;
        if (terminal.command && terminal.state !== "running") this.#changed(terminal.id);
      } else if (name === "terminals.removed") {
        this.#changed((data as EventData<"terminals.removed">).terminal);
      }
    });
  }

  stop() {
    this.#stopped = true;
    this.#waiting.clear();
    this.#unwatch();
  }

  permission(source: Source | undefined): Permission | undefined {
    if (!source) return;
    const { sessions } = this.#options;
    if (!sessions.canRunWorktreeSetup(source)) return () => false;
    return () => sessions.canRunWorktreeSetup(source);
  }

  start(
    session: string,
    worktree: string,
    project: string,
    permission: Permission | undefined,
    started: number,
    measured: WorktreeSetupStep[],
    restored = false,
  ) {
    const command = this.#options.approved(project);
    if (!restored && this.#latest(session)?.worktree === worktree) return;
    if (!command) {
      const pending = this.#options.unapproved?.(project);
      if (pending)
        this.#begin(
          session,
          worktree,
          pending.command,
          started,
          preparation(measured, false),
          undefined,
          undefined,
          undefined,
          false,
          pending.reason ??
            "Setup needs approval. Review whaleshark.json in the folder’s commands.",
        );
      return;
    }
    this.#begin(session, worktree, command, started, preparation(measured, false), permission);
  }

  waitForSetup(session: string, resume: () => void): boolean {
    const record = this.#latest(session);
    if (!record?.setup.waitForSetup) return false;
    if (record.setup.state === "succeeded" || record.setup.state === "skipped") return false;
    const agent = stepOf(record, "agent");
    if (agent.state === "cancelled") {
      agent.state = "pending";
      delete agent.reason;
      this.#save(record);
    }
    if (agent.state !== "pending") return false;
    this.#waiting.set(session, resume);
    return true;
  }

  agent(session: string, state: "running" | "succeeded" | "failed" | "cancelled") {
    this.#waiting.delete(session);
    if (this.#stopped) return;
    try {
      const record = this.#latest(session);
      if (!record) return;
      const step = stepOf(record, "agent");
      if (step.state === "succeeded" || step.state === "skipped") return;
      const now = this.#options.clock.now();
      if (state === "cancelled") {
        step.reason = "The turn was stopped before the agent started.";
      } else if (state === "running") {
        record.agentAt = now;
        delete step.elapsedMs;
        delete step.reason;
      } else {
        step.elapsedMs = elapsed(record.agentAt ?? record.commandAt, now);
        delete record.agentAt;
        if (state === "failed") step.reason = "The agent did not start.";
        else delete step.reason;
      }
      step.state = state;
      this.#save(record);
    } catch {
      this.#options.log(`Could not record the agent start for session ${session}.`);
    }
  }

  cleaned(session: string, worktree: string, id: string, text: string) {
    const { cleanup, db } = this.#options;
    if (!cleanup) throw stale();
    cleanup.addNoticeWith(session, id, { kind: "notice", text, cacheCleanup: id }, () => {
      db.prepare(`INSERT INTO worktree_cache_cleanups(session,worktree,cleanup) VALUES (?,?,?)
        ON CONFLICT(session) DO UPDATE SET worktree=excluded.worktree,cleanup=excluded.cleanup`).run(
        session,
        worktree,
        id,
      );
    });
  }

  #cleanup(session: string) {
    return this.#options.db
      .prepare("SELECT worktree,cleanup FROM worktree_cache_cleanups WHERE session=?")
      .get(session);
  }

  async afterCleanup({
    session,
    cacheCleanup,
  }: ParsedParams<"sessions.setupAfterCleanup">): Promise<Snapshot> {
    await this.#ready;
    const { sessions, approved, clock, cleanup } = this.#options;
    return sessions.inWorktree(session, () => {
      const row = this.#cleanup(session);
      const previous = this.#current(session);
      if (!row || row.cleanup !== cacheCleanup || previous?.setup.cacheCleanup === cacheCleanup)
        throw stale();
      const { project } = this.#available(session, String(row.worktree));
      if (
        !cleanup ||
        cleanup.busy(session) ||
        previous?.setup.state === "running" ||
        this.#waiting.has(session)
      )
        throw new MethodError(
          errorCode.sessionBusy,
          "Wait for the session to finish before running setup.",
        );
      const command = approved(project);
      if (!command) throw new MethodError(errorCode.notAllowed, revoked);
      sessions.checkTerminalCreation(session, false, command);
      this.#begin(
        session,
        String(row.worktree),
        command,
        clock.now(),
        preparation([], true),
        undefined,
        undefined,
        cacheCleanup,
      );
      return this.read({ session });
    });
  }

  async read({ session }: ParsedParams<"sessions.worktreeSetup">): Promise<Snapshot> {
    await this.#ready;
    const record = this.#current(session);
    const row = this.#cleanup(session);
    const pending =
      row &&
      row.cleanup !== record?.setup.cacheCleanup &&
      this.#options.sessions.worktreeOf(session, "allowed").worktree.id === row.worktree
        ? { pendingCleanup: String(row.cleanup) }
        : {};
    if (!record) return { setup: null, ...pending };
    const { setup } = record;
    const now = this.#options.clock.now();
    const agent = stepOf(record, "agent");
    if (setup.terminal && !this.#terminal(record)) {
      delete setup.terminal;
      if (setup.state === "failed" && setup.reason !== interrupted) setup.reason += outputGone;
      if (setup.state === "succeeded" && agent.state === "failed") agent.reason += outputGone;
    }
    if (setup.state === "running")
      stepOf(record, "setup").elapsedMs = elapsed(record.commandAt, now);
    if (agent.state === "running" && record.agentAt !== undefined)
      agent.elapsedMs = elapsed(record.agentAt, now);
    return { setup, ...pending };
  }

  running(session: string): boolean {
    return this.#current(session)?.setup.state === "running";
  }

  /** Every attempt in a worktree, oldest first. */
  attempts(worktree: string): { terminal: string | null; state: string }[] {
    return this.#options.db
      .prepare(
        "SELECT terminal, json_extract(snapshot, '$.state') AS state FROM worktree_setup_attempts WHERE worktree=? ORDER BY rowid",
      )
      .all(worktree)
      .map(({ terminal, state }) => ({
        terminal: terminal === null ? null : String(terminal),
        state: String(state),
      }));
  }

  ran(terminal: string): boolean {
    return (
      this.#options.db
        .prepare("SELECT 1 FROM worktree_setup_attempts WHERE terminal=?")
        .get(terminal) !== undefined
    );
  }

  async retry(action: Action): Promise<Snapshot> {
    await this.#ready;
    const { session } = action;
    const { sessions, approved, clock } = this.#options;
    return sessions.inWorktree(session, () => {
      const previous = this.#require(action);
      const cleanup = this.#cleanup(session);
      const cacheCleanup =
        cleanup?.worktree === previous.worktree ? String(cleanup.cleanup) : undefined;
      if (previous.setup.cacheCleanup && previous.setup.cacheCleanup !== cacheCleanup)
        throw stale();
      if (previous.setup.state !== "failed" && previous.setup.state !== "cancelled") throw stale();
      const fromStart =
        !!cacheCleanup && (!previous.setup.cacheCleanup || !!previous.setup.fromStart);
      // A message held for this setup is the only thing such a session waits for.
      const held = fromStart && this.#waiting.has(session);
      if (
        cacheCleanup &&
        !held &&
        (this.#options.cleanup?.busy(session) || this.#waiting.has(session))
      )
        throw new MethodError(
          errorCode.sessionBusy,
          "Wait for the session to finish before retrying setup.",
        );
      const { project } = this.#available(session, previous.worktree);
      const command = approved(project);
      if (!command) throw new MethodError(errorCode.notAllowed, revoked);
      sessions.checkTerminalCreation(session, false, command);
      this.#begin(
        session,
        previous.worktree,
        command,
        clock.now(),
        preparation([], true),
        undefined,
        cacheCleanup && !fromStart ? undefined : previous,
        cacheCleanup,
        fromStart,
      );
      return this.read(action);
    });
  }

  async cancel(action: Action): Promise<Snapshot> {
    await this.#ready;
    const { session, attempt } = action;
    const record = this.#require(action);
    if (record.setup.state !== "running" || this.#cancelling.has(attempt)) throw stale();
    this.#cancelling.add(attempt);
    try {
      const opening = this.#opening.get(attempt);
      if (opening) {
        opening.controller.abort();
        await opening.done;
      }
      const current = this.#require(action);
      const terminal = this.#terminal(current);
      if (terminal?.state === "running")
        await closeSetupTerminal(this.#options.terminals, terminal.id);
      else if (!opening) {
        this.#reconcile(current);
        throw stale();
      }
      this.#finish(this.#require(action), "cancelled", worktreeSetupStopped);
      return this.read({ session });
    } finally {
      this.#cancelling.delete(attempt);
    }
  }

  #current(session: string): Attempt | undefined {
    const record = this.#latest(session);
    if (
      record &&
      !this.#opening.has(record.setup.attempt) &&
      !this.#cancelling.has(record.setup.attempt)
    )
      this.#reconcile(record);
    return record;
  }

  #available(session: string, id: string) {
    const current = this.#options.sessions.worktreeOf(session, "refused");
    if (current.detached || current.worktree.id !== id || current.worktree.state !== "ready")
      throw new MethodError(
        errorCode.worktreeMissing,
        "The original worktree is unavailable. Setup cannot run here.",
      );
    return current;
  }

  #require({ session, attempt }: Action) {
    const record = this.#latest(session);
    if (record?.setup.attempt !== attempt) throw stale();
    return record;
  }

  #begin(
    session: string,
    worktree: string,
    choice: Approved,
    started: number,
    steps: WorktreeSetupStep[],
    permission?: Permission,
    previous?: Attempt,
    cacheCleanup = previous?.setup.cacheCleanup,
    fromStart = false,
    skip?: string,
  ) {
    const reinstall = !!cacheCleanup && !fromStart;
    const { clock, db } = this.#options;
    const { name, line, waitForSetup } = choice;
    const skipReason = skip ?? restricted;
    const allowed = !skip && (!permission || permission());
    const commandAt = clock.now();
    const attempt = randomUUID();
    const agent = previous && stepOf(previous, "agent");
    const record: Attempt = {
      session,
      worktree,
      commandAt,
      agentAt: previous?.agentAt,
      setup: {
        attempt,
        ...(cacheCleanup && { cacheCleanup }),
        ...(fromStart && { fromStart }),
        started,
        command: { name, line },
        waitForSetup: reinstall ? false : previous ? !!previous.setup.waitForSetup : !!waitForSetup,
        state: allowed ? "running" : "skipped",
        ...(!allowed && { ended: commandAt, reason: skipReason }),
        steps: [
          ...steps,
          allowed ? { kind: "setup", state: "running" } : skipped("setup", skipReason),
          reinstall
            ? skipped("agent", "Reinstalling packages does not start an agent.")
            : agent?.state === "succeeded"
              ? skipped("agent", "The agent already started.")
              : (agent ?? { kind: "agent", state: "pending" }),
        ],
      },
    };
    inDurableTransaction(db, () => this.#save(record));
    if (!allowed) return;
    const controller = new AbortController();
    const done = this.#launch(record, controller.signal, choice, permission)
      .catch(() => this.#options.log(`Could not record the setup result for worktree ${worktree}.`))
      .finally(() => this.#opening.delete(attempt));
    this.#opening.set(attempt, { controller, done });
  }

  async #launch(
    { session, worktree, setup }: Attempt,
    signal: AbortSignal,
    expected: Approved,
    permission?: Permission,
  ) {
    const { terminals, approved } = this.#options;
    const { command, attempt } = setup;
    const action = { session, attempt };
    let terminal: Terminal;
    let denied = false;
    try {
      terminal = await terminals.create(
        { session },
        { cols: 100, rows: 28 },
        "user",
        signal,
        undefined,
        command,
        (folder) => {
          const current = this.#available(session, worktree);
          if (current.worktree.sessionFolder !== folder)
            throw new MethodError(errorCode.worktreeMissing, "The working folder changed.");
          const choice = approved(current.project);
          if (
            !choice ||
            !sameDefinition(choice, expected) ||
            choice.repository !== expected.repository
          )
            throw new MethodError(
              errorCode.notAllowed,
              "Setup approval changed before the command could start.",
            );
          if (permission && !permission()) {
            denied = true;
            throw new MethodError(errorCode.notAllowed, restricted);
          }
        },
      );
    } catch (error) {
      if (this.#stopped || signal.aborted) return;
      if (
        expected.repository &&
        error instanceof MethodError &&
        (error.code === errorCode.notFound || error.code === errorCode.notAllowed)
      )
        denied = true;
      const message =
        error instanceof MethodError ? error.message : "The setup terminal could not start.";
      this.#finish(this.#require(action), denied ? "skipped" : "failed", message);
      return;
    }
    if (this.#stopped) return;
    const record = this.#require(action);
    record.setup.terminal = terminal.id;
    this.#save(record);
    if (!signal.aborted) this.#reconcile(record);
  }

  #changed(id: string) {
    const { db, terminals, log } = this.#options;
    void terminals
      .settled()
      .then(() => {
        if (this.#stopped) return;
        const row = db
          .prepare("SELECT session FROM worktree_setup_attempts WHERE terminal=? AND running=1")
          .get(id);
        if (!row) return;
        const record = this.#latest(String(row.session));
        if (record?.setup.terminal === id && !this.#cancelling.has(record.setup.attempt))
          this.#reconcile(record);
      })
      .catch(() => log(`Could not check setup after terminal ${id} changed.`));
  }

  #terminal({ session, setup }: Attempt) {
    return setup.terminal
      ? this.#options.terminals
          .list({ session })
          .find(
            (terminal) =>
              terminal.id === setup.terminal &&
              terminal.state !== "lost" &&
              terminal.command?.line === setup.command.line &&
              terminal.command.name === setup.command.name,
          )
      : undefined;
  }

  #reconcile(record: Attempt) {
    if (record.setup.state !== "running") return;
    const terminal = this.#terminal(record);
    if (!terminal) return this.#finish(record, "failed", interrupted);
    if (terminal.state !== "exited") return;
    const exit = terminal.exit!;
    if (exit.code !== null) record.setup.exitCode = exit.code;
    const reason =
      exit.code === 0
        ? undefined
        : exit.signal
          ? `The command ended with ${exit.signal}.`
          : `The command exited with code ${exit.code}.`;
    this.#finish(
      record,
      exit.code === 0 ? "succeeded" : "failed",
      reason,
      this.#options.terminals.exitedAt(terminal.id),
    );
  }

  #finish(
    record: Attempt,
    state: Exclude<WorktreeSetup["state"], "running">,
    reason?: string,
    at = this.#options.clock.now(),
  ) {
    const { setup } = record;
    setup.state = state;
    setup.ended = Math.max(at, record.commandAt);
    if (reason) setup.reason = Array.from(reason).slice(0, 1024).join("");
    const step = stepOf(record, "setup");
    step.state = state;
    step.elapsedMs = elapsed(record.commandAt, setup.ended);
    step.reason = setup.reason;
    this.#save(record);
    if (
      (!setup.cacheCleanup || setup.fromStart) &&
      (state === "succeeded" || state === "skipped")
    ) {
      const resume = this.#waiting.get(record.session);
      this.#waiting.delete(record.session);
      if (resume) queueMicrotask(resume);
    }
  }

  #latest(session: string): Attempt | undefined {
    const row = this.#options.db
      .prepare(
        "SELECT worktree, command_at, agent_at, snapshot FROM worktree_setup_attempts WHERE session=? ORDER BY rowid DESC LIMIT 1",
      )
      .get(session);
    if (!row) return undefined;
    return {
      session,
      worktree: String(row.worktree),
      commandAt: Number(row.command_at),
      ...(row.agent_at !== null && { agentAt: Number(row.agent_at) }),
      setup: worktreeSetupSchema.parse(JSON.parse(String(row.snapshot))),
    };
  }

  #save({ worktree, session, commandAt, agentAt, setup }: Attempt) {
    this.#options.db
      .prepare(`INSERT INTO worktree_setup_attempts
      (worktree,attempt,session,command_at,agent_at,snapshot,terminal,running) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(worktree,attempt) DO UPDATE SET agent_at=excluded.agent_at, snapshot=excluded.snapshot,
      terminal=excluded.terminal, running=excluded.running`)
      .run(
        worktree,
        setup.attempt,
        session,
        commandAt,
        agentAt ?? null,
        JSON.stringify(setup),
        setup.terminal ?? null,
        Number(setup.state === "running"),
      );
  }
}
