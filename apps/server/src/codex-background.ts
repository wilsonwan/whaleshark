import { isDeepStrictEqual } from "node:util";
import { maxBackgroundEntries } from "@whaleshark/protocol";
import type { BackgroundEnd, BackgroundWork, SubagentStop } from "./adapter.ts";
import type { TextCleaner } from "./clean-text.ts";
import { isFields, type Fields } from "./codex-rpc.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";

export interface CodexBackgroundSink {
  protectFiles(running: boolean): void;
  report(list: readonly BackgroundWork[]): void;
  request(method: string, params: Fields): Promise<unknown>;
  clean: TextCleaner;
  clock?: SessionClock;
}

interface Command {
  thread: string;
  /** What Codex calls the running process. */
  process: string;
  since: number;
  unconfirmed?: boolean;
}

interface Work extends BackgroundWork, Command {
  stopping?: true;
  ended?: () => void;
}

const maxText = 200;
const maxCommands = 256;
const maxRunning = 24;
const maxEnded = 8;
const maxIdLength = 512;
const stopMs = 10_000;

const failedStop: SubagentStop = { outcome: "failed", text: "Codex could not stop it" };

const nameOf = (thread: string, process: string) => JSON.stringify([thread, process]);

const idOf = (value: unknown) =>
  typeof value === "string" && value !== "" && value.length <= maxIdLength
    ? structuredClone(value)
    : undefined;

/**
 * The commands of Codex that outlive their turn. Codex reports the end of each as it reports that
 * of any command, with the turn that began it. The list of its background terminals is
 * experimental. Unconfirmed commands protect files without appearing in the list.
 */
export class CodexBackground {
  readonly #sink: CodexBackgroundSink;
  readonly #clock: SessionClock;
  #commands = new Map<string, Command>();
  #works: Work[] = [];
  #children: BackgroundWork[] = [];
  #recentEnds: Work[] = [];
  #serial = 0;
  #protecting = false;
  /** Called when the last command ends, while `stopAll` waits for that. */
  #noneRuns: (() => void) | undefined;

  constructor(sink: CodexBackgroundSink) {
    this.#sink = sink;
    this.#clock = sink.clock ?? systemSessionClock;
  }

  notification(method: string, params: unknown, betweenTurns = false): void {
    if (method === "thread/closed" && isFields(params)) return this.#closed(params.threadId);
    if (method !== "item/started" && method !== "item/completed") return;
    if (!isFields(params) || !isFields(params.item)) return;
    if (params.item.type !== "commandExecution") return;
    const thread = idOf(params.threadId);
    const process = idOf(params.item.processId);
    if (!thread || !process) return;
    const name = nameOf(thread, process);
    if (method === "item/completed") return this.#completed(name, params.item.status);
    if (this.#commands.size >= maxCommands) return;
    this.#commands.set(name, {
      thread,
      process,
      since: this.#clock.now(),
      unconfirmed: betweenTurns,
    });
    if (betweenTurns) this.#protectFiles();
  }

  #completed(name: string, status: unknown): void {
    this.#commands.delete(name);
    this.#protectFiles();
    const work = this.#running.find((one) => nameOf(one.thread, one.process) === name);
    if (!work) return;
    this.#end(work, status === "completed" ? "done" : work.stopping ? "stopped" : "failed");
  }

  /** The commands of a closed thread end with it, and no message may say so. */
  #closed(thread: unknown): void {
    for (const [name, command] of this.#commands)
      if (command.thread === thread) this.#commands.delete(name);
    this.#protectFiles();
    for (const work of this.#running) if (work.thread === thread) this.#end(work, "stopped");
  }

  #end(work: Work, how: BackgroundEnd): void {
    work.end = { at: this.#clock.now(), how };
    work.ended?.();
    this.#recentEnds.push(work);
    this.#recentEnds = this.#recentEnds.slice(-maxEnded);
    this.#works = this.#works.filter((work) => !work.end || this.#recentEnds.includes(work));
    this.#report();
  }

  #protectPending(): Command[] {
    const pending = [...this.#commands.values()].filter((one) => !this.#lists(one));
    for (const command of pending) command.unconfirmed = true;
    this.#protectFiles();
    return pending;
  }

  /** Lists what still runs after a turn. */
  async turnEnded(): Promise<void> {
    const pending = this.#protectPending();
    const threads = this.#threads(pending);
    const listed = new Set<string>();
    const found = new Map<string, string>();
    await Promise.all(
      threads.map(async (threadId) => {
        const answer = await this.#sink
          .request("thread/backgroundTerminals/list", { threadId })
          .catch(() => undefined);
        if (!isFields(answer) || !Array.isArray(answer.data)) return;
        listed.add(threadId);
        for (const entry of answer.data as unknown[])
          if (isFields(entry) && typeof entry.processId === "string")
            found.set(
              nameOf(threadId, entry.processId),
              typeof entry.command === "string" ? entry.command : "",
            );
      }),
    );
    for (const command of pending) if (listed.has(command.thread)) command.unconfirmed = false;
    let changed = false;
    for (const [name, command] of this.#commands) {
      const text = found.get(name);
      if (text === undefined || this.#lists(command) || this.#running.length >= maxRunning)
        continue;
      this.#works.push({
        ...command,
        key: `background/${++this.#serial}`,
        kind: "command",
        text: this.#sink.clean.line(text, maxText) || "A command",
      });
      changed = true;
    }
    if (changed) this.#report();
    this.#protectFiles();
  }

  #protectFiles(): void {
    if (this.#commands.size === 0) this.#noneRuns?.();
    const running = [...this.#commands.values()].some((command) => command.unconfirmed);
    if (running === this.#protecting) return;
    this.#protecting = running;
    this.#sink.protectFiles(running);
  }

  get #running(): Work[] {
    return this.#works.filter((work) => !work.end);
  }

  #lists(command: Command): boolean {
    return this.#running.some(
      ({ thread, process }) => thread === command.thread && process === command.process,
    );
  }

  #threads(commands: readonly Command[]): string[] {
    return [...new Set(commands.map(({ thread }) => thread))];
  }

  async stop(key: string): Promise<SubagentStop> {
    const work = this.#running.find((one) => one.key === key);
    if (!work) return failedStop;
    work.stopping = true;
    const { thread: threadId, process: processId } = work;
    await this.#ended([work], stopMs, () =>
      this.#sink.request("thread/backgroundTerminals/terminate", { threadId, processId }),
    );
    if (work.end?.how === "stopped") return { outcome: "stopped" };
    delete work.stopping;
    return failedStop;
  }

  /**
   * Ends every command that runs, listed or not. Resolves to whether none is left after `ms`.
   * Codex answers the request first and reports the end of each command a moment later.
   */
  async stopAll(ms: number): Promise<boolean> {
    this.#protectPending();
    for (const work of this.#running) work.stopping = true;
    const threads = this.#threads([...this.#commands.values()]);
    if (threads.length === 0) return true;
    await new Promise<void>((resolve) => {
      const finish = () => {
        this.#clock.clearTimeout(timer);
        this.#noneRuns = undefined;
        resolve();
      };
      const timer = this.#clock.setTimeout(finish, ms);
      this.#noneRuns = finish;
      Promise.all(
        threads.map((threadId) =>
          this.#sink.request("thread/backgroundTerminals/clean", { threadId }),
        ),
      ).catch(finish);
    });
    return this.#commands.size === 0;
  }

  /** Waits for the ends of `works` after the request, for `ms` at most. */
  #ended(works: readonly Work[], ms: number, request: () => Promise<unknown>): Promise<void> {
    return new Promise((resolve) => {
      const finish = () => {
        this.#clock.clearTimeout(timer);
        resolve();
      };
      const timer = this.#clock.setTimeout(finish, ms);
      for (const work of works) {
        const before = work.ended;
        work.ended = () => {
          before?.();
          if (works.every((one) => one.end)) finish();
        };
      }
      request().then(() => {
        if (works.length === 0) finish();
      }, finish);
    });
  }

  /** Lets go of everyone who waits for an end, when no message can come any more. */
  close(): void {
    this.#commands.clear();
    this.#protectFiles();
    for (const work of this.#works) work.ended?.();
  }

  setChildren(children: BackgroundWork[]): void {
    if (isDeepStrictEqual(children, this.#children)) return;
    this.#children = children;
    this.#report();
  }

  #report(): void {
    const children = this.#children.slice(0, maxBackgroundEntries - this.#running.length);
    const excess = this.#works.length + children.length - maxBackgroundEntries;
    const dropped = this.#recentEnds.slice(0, Math.max(0, excess));
    const commands = this.#works
      .filter((work) => !dropped.includes(work))
      .map(({ key, kind, text, since, end }) => ({
        key,
        kind,
        text,
        since,
        ...(end && { end }),
      }));
    this.#sink.report([...commands, ...children].sort((a, b) => a.since - b.since));
  }
}
