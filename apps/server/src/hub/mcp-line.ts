import { isDeepStrictEqual } from "node:util";
import { formatTrace } from "@whaleshark/protocol";
import { osReason } from "../exit.ts";
import { hubChanged } from "../record/hub.ts";
import { record } from "../record/index.ts";
import type { SessionClock } from "../timeline.ts";
import {
  atEachAddress,
  openLineToHub,
  type NoLine,
  type startSsh,
  type WayToHub,
} from "./courier.ts";
import { maxCalls } from "./mcp-counter.ts";
import { maxReplyBytes, readReply, type HubReply, type HubServer } from "./mcp-replies.ts";
import { LineReader, maxRequestBytes, type McpRequest } from "./mcp-requests.ts";
import type { Outcome } from "./mcp-session.ts";
import { hubMcpWord } from "./program.ts";

type Refusal = NoLine;
type Child = ReturnType<typeof startSsh>;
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
const ended = { failure: "The connection to the hub ended." };
const unreachable = { failure: "The hub cannot be reached now." };

export interface HubLineOptions {
  clock: SessionClock;
  log: (line: string) => void;
  /** How to reach the hub, once this computer joined. */
  way: () => WayToHub | undefined;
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
  #child: Child | undefined;
  #opening: Promise<boolean> | undefined;
  #stopped = new AbortController();
  #refusedAt: number | undefined;
  #idle: unknown;
  #last = 0;
  #told: HubServer[] | undefined;
  #apps = false;
  #takesTraces = false;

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

  async ask(asked: HubQuestion, signal: AbortSignal, apps = false): Promise<Outcome> {
    const { link } = record;
    const request = asked.do === "call" && link ? { ...asked, trace: formatTrace(link) } : asked;
    const bytes = Buffer.byteLength(
      JSON.stringify({ ...request, ...(apps && { apps: true }), id: 0x7fff_ffff }),
    );
    if (bytes > maxRequestBytes)
      return { failure: `The hub takes at most ${maxRequestBytes / 1024} KiB in one call.` };
    if (!(await this.connect())) return unreachable;
    if (signal.aborted || !this.#child) return ended;
    if ((asked.do === "app" || (asked.do === "call" && asked.fromApp)) && (!apps || !this.#apps))
      return unreachable;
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
        request: apps && this.#apps ? { ...request, apps: true } : request,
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
      const { request, id } = question;
      this.#send(
        request.do === "call" && !this.#takesTraces
          ? { ...request, id, trace: undefined }
          : { ...request, id },
      );
    }
  }

  #send(request: McpRequest): void {
    this.#child?.stdin.write(`${JSON.stringify(request)}\n`);
  }

  async #open(way: WayToHub, signal: AbortSignal) {
    const { state: failure, mayPass } = await atEachAddress(
      way,
      async (address, connectSeconds) => ({
        state: await this.#try({ way, address, word: hubMcpWord }, { signal, connectSeconds }),
      }),
      signal,
    );
    if (signal.aborted) return false;
    if (failure === "open") return true;
    if (refusals.includes(failure) && !mayPass) this.#refusedAt = this.#options.clock.now();
    this.#options.log(`Cannot use the MCP servers of the hub: ${failure}`);
    hubChanged("mcp", failure);
    this.#end(failure);
    return false;
  }

  #try(
    question: Parameters<typeof openLineToHub>[0],
    { signal, connectSeconds }: { signal: AbortSignal; connectSeconds: number },
  ): Promise<"open" | Refusal> {
    const { clock, start } = this.#options;
    return new Promise((resolve) => {
      const attempt = new AbortController();
      const reader = new LineReader(maxReplyBytes);
      const late = clock.setTimeout(() => attempt.abort(), openMs);
      const settle = (state: "open" | Refusal) => {
        clock.clearTimeout(late);
        resolve(state);
      };
      const receive = (child: Child, chunk: Buffer) => {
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
      let opened: Child | undefined;
      const events = {
        opened: (child: Child, rest: Buffer) => {
          opened = child;
          child.stdout.on("data", (chunk: Buffer) => receive(child, chunk));
          if (rest.length) receive(child, rest);
        },
        ended: (why: Refusal | undefined) => {
          settle(why ?? "failed");
          if (opened && this.#child === opened) this.#end("unreachable");
        },
      };
      try {
        const both = AbortSignal.any([signal, attempt.signal]);
        const first = `${JSON.stringify(opening)}\n`;
        openLineToHub(question, first, events, { signal: both, start, connectSeconds });
      } catch (error) {
        this.#options.log(`Could not start ssh for the MCP servers of the hub: ${osReason(error)}`);
        settle("failed");
      }
    });
  }

  #opened(child: Child): void {
    this.#child = child;
    this.#apps = false;
    this.#told = undefined;
    this.#refusedAt = undefined;
    this.state = "open";
    hubChanged("mcp", "open");
    this.#watchIdle();
  }

  #take(reply: HubReply): void {
    if (reply.is === "servers") {
      this.#apps = reply.apps === true;
      this.#takesTraces = reply.traces === true;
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
