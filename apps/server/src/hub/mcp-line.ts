import { isDeepStrictEqual } from "node:util";
import { isSystemError, osReason } from "../exit.ts";
import type { SessionClock } from "../timeline.ts";
import { readFailure, startSsh, telling, type Way } from "./courier.ts";
import { maxCalls } from "./mcp-counter.ts";
import { maxReplyBytes, readReply, type HubReply, type HubServer } from "./mcp-replies.ts";
import { LineReader, maxRequestBytes, type McpRequest } from "./mcp-requests.ts";
import type { Outcome } from "./mcp-session.ts";
import { hubMcpWord, readHubTakeLine } from "./program.ts";

type Refusal =
  | "gone"
  | "refused"
  | "not-running"
  | "busy"
  | "old"
  | "other-key"
  | "unreachable"
  | "no-program"
  | "failed";
/** `new` until the hub was asked. Every other word than `open` says why it cannot be used. */
export type LineState = "new" | "open" | Refusal;

type Asked = Extract<McpRequest, { id: number; server: string }>;
type Unnumbered<R> = R extends unknown ? Omit<R, "id"> : never;
export type HubQuestion = Unnumbered<Asked>;

export const openMs = 30_000;
export const lineIdleMs = 30 * 60_000;
/** How long a refusal stands before the hub is asked again. Joining it again ends this at once. */
export const restMs = 30_000;
const refusals: readonly LineState[] = ["gone", "refused", "other-key"];
/** Asks for nothing. A hub of an earlier version answers only once it has read a line. */
const opening: McpRequest = { do: "end", session: 0 };
const maxWaiting = 64;
const maxNoiseBytes = 64 * 1024;
const ended = { failure: "The connection to the hub ended." };
const unreachable = { failure: "The hub cannot be reached now." };

export interface HubLineOptions {
  clock: SessionClock;
  log: (line: string) => void;
  /** The folder of the key, and how to reach the hub, once this computer joined. */
  way: () => (Pick<Way, "user" | "addresses"> & { folder: string }) | undefined;
  /** Hears of the servers that this computer may use now. */
  servers: (servers: HubServer[]) => void;
  changed: () => void;
  start?: typeof startSsh;
}

interface Question {
  request: HubQuestion;
  id?: number;
  done: (outcome: Outcome) => void;
}

/** The connection of a computer to the MCP servers of its hub. It opens when it is needed. */
export class HubLine {
  state: LineState = "new";
  readonly #options: HubLineOptions;
  readonly #running = new Map<number, Question>();
  #waiting: Question[] = [];
  #child: ReturnType<typeof startSsh> | undefined;
  #opening: Promise<boolean> | undefined;
  #stopped = new AbortController();
  #refusedAt: number | undefined;
  #idle: unknown;
  #last = 0;
  #told: HubServer[] | undefined;

  constructor(options: HubLineOptions) {
    this.#options = options;
  }

  get isOpen(): boolean {
    return this.#child !== undefined;
  }

  get hasFailed(): boolean {
    return this.state !== "new" && this.state !== "open";
  }

  /** Whether the servers of the hub can be used. After a refusal it says no for a while. */
  connect(): Promise<boolean> {
    if (this.#child) return Promise.resolve(true);
    if (this.#opening) return this.#opening;
    const { clock, way } = this.#options;
    const to = way();
    const isResting = this.#refusedAt !== undefined && clock.now() - this.#refusedAt < restMs;
    if (!to || isResting) return Promise.resolve(false);
    const { signal } = this.#stopped;
    const opening = this.#open(to, signal).finally(() => {
      if (this.#opening === opening) this.#opening = undefined;
    });
    this.#opening = opening;
    return opening;
  }

  /** Ends the connection and forgets how it went, for example because there is another way. */
  reset(): void {
    this.#stopped.abort();
    this.#stopped = new AbortController();
    this.#opening = undefined;
    this.#refusedAt = undefined;
    this.#end("new");
  }

  async ask(request: HubQuestion, signal: AbortSignal): Promise<Outcome> {
    const bytes = Buffer.byteLength(JSON.stringify({ ...request, id: 0x7fff_ffff }));
    if (bytes > maxRequestBytes)
      return { failure: `The hub takes at most ${maxRequestBytes / 1024} KiB in one call.` };
    if (!(await this.connect())) return unreachable;
    if (signal.aborted || !this.#child) return ended;
    if (this.#waiting.length >= maxWaiting)
      return { failure: "Too many calls wait for the hub. Try again." };
    return new Promise((resolve) => {
      const cancel = () => {
        this.#waiting = this.#waiting.filter((other) => other !== question);
        if (question.id !== undefined && this.#running.delete(question.id))
          this.#send({ do: "cancel", id: question.id });
        question.done(ended);
        this.#next();
      };
      const question: Question = {
        request,
        done: (outcome) => {
          signal.removeEventListener("abort", cancel);
          resolve(outcome);
        },
      };
      signal.addEventListener("abort", cancel, { once: true });
      this.#waiting.push(question);
      this.#next();
    });
  }

  /** Ends the sessions at the MCP servers that this number stands for. */
  endSession(session: number): void {
    this.#send({ do: "end", session });
  }

  #next(): void {
    this.#watchIdle();
    while (this.#running.size < maxCalls) {
      const question = this.#waiting.shift();
      if (!question) return;
      question.id = this.#last = (this.#last + 1) % 0x7fff_ffff;
      this.#running.set(question.id, question);
      this.#send({ ...question.request, id: question.id });
    }
  }

  #send(request: McpRequest): void {
    this.#child?.stdin.write(`${JSON.stringify(request)}\n`);
  }

  async #open(to: NonNullable<ReturnType<HubLineOptions["way"]>>, signal: AbortSignal) {
    let failure: Refusal = "unreachable";
    for (const address of to.addresses) {
      const state = await this.#try(to, address, signal);
      if (signal.aborted) return false;
      if (state === "open") return true;
      if (!telling.includes(state)) {
        failure = state;
        break;
      }
      if (telling.indexOf(state) < telling.indexOf(failure)) failure = state;
    }
    if (refusals.includes(failure)) this.#refusedAt = this.#options.clock.now();
    this.#options.log(`Cannot use the MCP servers of the hub: ${failure}`);
    this.#end(failure);
    return false;
  }

  #try(
    { folder, user }: { folder: string; user: string },
    address: Way["addresses"][number],
    signal: AbortSignal,
  ): Promise<"open" | Refusal> {
    const { clock, start = startSsh } = this.#options;
    return new Promise((resolve) => {
      let child: ReturnType<typeof startSsh>;
      try {
        child = start(folder, user, address, hubMcpWord, { signal });
      } catch (error) {
        this.#options.log(`Could not start ssh for the MCP servers of the hub: ${osReason(error)}`);
        return resolve("failed");
      }
      const reader = new LineReader(maxReplyBytes);
      const late = clock.setTimeout(() => child.kill("SIGKILL"), openMs);
      const settle = (state: "open" | Refusal) => {
        clock.clearTimeout(late);
        resolve(state);
      };
      let noise: Buffer | undefined = Buffer.alloc(0);
      let errors = "";
      const receive = (chunk: Buffer) => {
        for (const line of reader.push(chunk) ?? [undefined]) {
          const reply = line && readReply(line);
          if (!reply) {
            this.#options.log("The hub sent something else than an answer of its MCP servers");
            settle("failed");
            child.kill("SIGKILL");
            return;
          }
          if (signal.aborted) return;
          if (reply.is === "servers" && this.#child !== child) this.#opened(child);
          this.#take(reply);
          if (reply.is === "servers") settle("open");
        }
      };
      child.stdout.on("data", (chunk: Buffer) => {
        if (!noise) return receive(chunk);
        noise = Buffer.concat([noise, chunk]);
        const opened = /^WHALESHARK-HUB 1 open\n/m.exec(noise.toString("latin1"));
        if (opened) {
          const rest = noise.subarray(opened.index + opened[0].length);
          noise = undefined;
          if (rest.length) receive(rest);
        } else if (noise.length > maxNoiseBytes) child.kill("SIGKILL");
      });
      child.stderr.setEncoding("utf8").on("data", (text: string) => {
        errors = (errors + text).slice(-maxNoiseBytes);
      });
      child.stdin.on("error", () => {});
      child.stdin.write(`${JSON.stringify(opening)}\n`);
      child.once("error", (error) => {
        if (isSystemError(error) && error.code === "ENOENT") settle("no-program");
      });
      child.once("close", () => {
        const state = noise && readHubTakeLine(noise.toString("latin1"));
        if (state) settle(state === "invalid" ? "old" : state === "taken" ? "failed" : state);
        else settle(noise ? readFailure(errors) : "failed");
        if (this.#child === child) this.#end("unreachable");
      });
    });
  }

  #opened(child: ReturnType<typeof startSsh>): void {
    this.#child = child;
    this.#told = undefined;
    this.#refusedAt = undefined;
    this.state = "open";
    this.#watchIdle();
  }

  #take(reply: HubReply): void {
    if (reply.is === "servers") {
      if (isDeepStrictEqual(reply.servers, this.#told)) return;
      this.#told = reply.servers;
      return this.#options.servers(reply.servers);
    }
    const question = this.#running.get(reply.id);
    if (!question) return;
    this.#running.delete(reply.id);
    question.done("result" in reply ? { result: reply.result } : { failure: reply.message });
    this.#next();
  }

  #end(state: LineState): void {
    const child = this.#child;
    this.#child = undefined;
    child?.kill("SIGKILL");
    this.#options.clock.clearTimeout(this.#idle);
    const questions = [...this.#running.values(), ...this.#waiting];
    this.#running.clear();
    this.#waiting = [];
    for (const { done } of questions) done(ended);
    if (this.state === state) return;
    this.state = state;
    this.#options.changed();
  }

  #watchIdle(): void {
    const { clock } = this.#options;
    clock.clearTimeout(this.#idle);
    this.#idle = clock.setTimeout(() => {
      if (this.#running.size) this.#watchIdle();
      else this.#end("new");
    }, lineIdleMs);
  }
}
