import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { Answer, PermissionMode } from "@whaleshark/protocol";
import { maxTurnRequests, OpenCodeRequests } from "./opencode-requests.ts";
import { permissions } from "./opencode-permissions.ts";
import type {
  AdapterOpenOptions,
  AdapterSession,
  AgentAdapter,
  ModeSwitch,
  ModelSwitch,
} from "./adapter.ts";
import type { AgentEnvironment } from "./agent-environment.ts";
import { checkFolder, type ProcessExit } from "./agent-process.ts";
import { findProgram, pathFolders } from "./agent-program.ts";
import {
  compareVersions,
  formatVersion,
  minimumVersions,
  readProgramVersion,
} from "./agent-versions.ts";
import { fields, lostTouch, maxEventBytes, OpenCodeError, readEvents } from "./opencode-http.ts";
import { OpenCodeTurn } from "./opencode-mapping.ts";
import { startOpenCode, type OpenCodeProgram, type PrivateServer } from "./opencode-process.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";

function home(env: AgentEnvironment): string {
  return env.HOME && isAbsolute(env.HOME) ? env.HOME : homedir();
}

export function installedOpenCode(env: AgentEnvironment): OpenCodeProgram | undefined {
  const folder = home(env);
  const command = findProgram("opencode", [
    ...pathFolders(env.PATH),
    join(folder, ".local", "bin"),
    join(folder, ".opencode", "bin"),
  ]);
  return command ? { command, args: [] } : undefined;
}

interface Options {
  locate: (env: AgentEnvironment) => OpenCodeProgram | undefined;
  clock?: SessionClock;
}

export function openCodeAdapter({ locate, clock = systemSessionClock }: Options): AgentAdapter {
  const minimum = minimumVersions.opencode;
  const outdated = (version: string) =>
    `OpenCode ${version} is older than ${formatVersion(minimum)}, the oldest version Whaleshark supports. Update OpenCode, then `;
  return {
    id: "opencode",
    name: "OpenCode",
    setup: {
      install: {
        command: "curl -fsSL https://opencode.ai/v2/install | bash",
        docs: "https://opencode.ai/docs",
      },
      signIn: { program: locate, args: ["auth", "login", "{provider}"] },
    },
    permissionModes: [
      { mode: "ask", enforcedBy: "agent" },
      { mode: "accept-edits", enforcedBy: "agent" },
      { mode: "full-access", enforcedBy: "agent" },
    ],
    capabilities: {
      steer: false,
      models: false,
      compact: false,
      contextUsage: false,
      limits: false,
      limitStop: false,
      spendReset: false,
      commands: false,
      images: false,
      files: false,
    },
    listModels: async () => [],
    async check({ env, signal }) {
      const program = locate(env);
      if (!program)
        return {
          state: "missing",
          version: null,
          message: "OpenCode is not installed on this machine. Install it, then check again.",
        };
      const found = await readProgramVersion({ ...program, cwd: home(env), env, signal, clock });
      if (!found)
        return {
          state: "unknown",
          version: null,
          message:
            "Whaleshark could not read the version of OpenCode. Check that OpenCode runs, then check again.",
        };
      const version = formatVersion(found);
      if (compareVersions(found, minimum) < 0)
        return { state: "outdated", version, message: outdated(version) + "check again." };
      return { state: "ready", version };
    },
    async open(open) {
      if (!open.trusted)
        throw new Error(
          "OpenCode cannot run in a project that is not trusted yet. Trust the project, then send the message again.",
        );
      const program = locate(open.env);
      if (!program)
        throw new Error(
          "OpenCode is not installed on this machine. Install it, then send the message again.",
        );
      checkFolder(open.folder);
      return new OpenCodeAdapterSession(open, async (signal, onExit) => {
        const version = await readProgramVersion({
          ...program,
          cwd: open.folder,
          env: open.env,
          signal,
          clock,
        });
        if (!version)
          throw new Error(
            "Whaleshark could not read the version of OpenCode, so it did not start it. Check that OpenCode runs, then send the message again.",
          );
        if (compareVersions(version, minimum) < 0)
          throw new Error(outdated(formatVersion(version)) + "send the message again.");
        open.log(
          `Starting OpenCode ${formatVersion(version)} at ${program.command} for session ${open.sessionId}`,
        );
        const server = await startOpenCode(program, open, clock, onExit, signal);
        return new OpenCodeSession(open, server, clock);
      });
    },
  };
}

type Turn = {
  id: string;
  phase: "preparing" | "submitted" | "enqueued" | "running";
  mapping: OpenCodeTurn;
  stopping: boolean;
  interruptSent?: boolean;
  submittedAt?: number;
  enqueuedAt?: number;
  acknowledged?: boolean;
  requests?: OpenCodeRequests;
  recovery?: Recovery;
  recoverRequests?: boolean;
};

type Recovery = {
  buffered: string[];
  bytes: number;
  timer?: unknown;
};

export class Reconnects {
  #times: number[] = [];
  take(now: number): boolean {
    this.#times = this.#times.filter((time) => now - time < 60_000);
    if (this.#times.length >= 5) return false;
    this.#times.push(now);
    return true;
  }
}

function validId(id: unknown): id is string {
  return typeof id === "string" && /^[a-zA-Z0-9_-]{1,1024}$/.test(id);
}

const refusal = "OpenCode refused this permission mode.";
class ModeRefused extends OpenCodeError {}

function modeError(error: unknown): never {
  if (error instanceof OpenCodeError && [400, 403, 422].includes(error.status))
    throw new ModeRefused(refusal);
  throw error;
}

export class OpenCodeSession {
  readonly #open: AdapterOpenOptions;
  readonly #server: PrivateServer;
  readonly #clock: SessionClock;
  #id: string | undefined;
  #turn: Turn | undefined;
  #closed = false;
  #late = 0;
  #replyEvents = new Map<string, number>();
  #mode: PermissionMode;
  #released?: Promise<void>;
  #preparing?: Promise<void>;
  #switching?: Promise<ModeSwitch>;
  #failure?: string;
  #closing: Promise<void> | undefined;
  #settled: (() => void) | undefined;

  constructor(open: AdapterOpenOptions, server: PrivateServer, clock: SessionClock) {
    this.#open = open;
    this.#server = server;
    this.#mode = open.mode;
    this.#clock = clock;
    void this.#listen(server.events);
  }

  async #rules(mode: PermissionMode) {
    const config = mode === "full-access" ? undefined : await this.#server.http.get("/config");
    return permissions(mode, config, home(this.#open.env));
  }

  async #replace(mode: PermissionMode) {
    const permissions = await this.#rules(mode);
    await this.#server.http.patch(`/session/${this.#id}`, { permissions }).catch(modeError);
  }

  setMode(mode: PermissionMode): Promise<ModeSwitch> {
    if (this.closed) return Promise.resolve({ outcome: "failed", text: lostTouch });
    if (!this.#id && !this.#preparing) {
      this.#mode = mode;
      return Promise.resolve({ outcome: "switched" });
    }
    if (this.#switching)
      return Promise.resolve({
        outcome: "failed",
        text: "Wait for OpenCode to finish switching modes, then try again.",
      });
    this.#switching = this.#switch(mode).finally(() => {
      this.#switching = undefined;
    });
    return this.#switching;
  }

  async #switch(mode: PermissionMode): Promise<ModeSwitch> {
    try {
      if (this.#preparing) await this.#preparing;
      if (this.closed) return { outcome: "failed", text: lostTouch };
      if (this.#id) await this.#replace(mode);
      if (this.closed) return { outcome: "failed", text: lostTouch };
      this.#mode = mode;
      return { outcome: "switched" };
    } catch (error) {
      if (!this.closed && error instanceof ModeRefused)
        return { outcome: "refused", text: refusal };
      if (error instanceof OpenCodeError && error.status === 409)
        return {
          outcome: "failed",
          text: "Stop the turn or wait for it to finish, then try again.",
        };
      this.#fail(error);
      return { outcome: "failed", text: lostTouch };
    }
  }

  async #prepare(): Promise<void> {
    if (this.#id) return this.#replace(this.#mode);
    const { http } = this.#server;
    const { reference, folder } = this.#open;
    const response =
      reference === undefined
        ? await http
            .post("/session", {
              location: { directory: folder },
              permissions: await this.#rules(this.#mode),
            })
            .catch(modeError)
        : await http.get("/session/" + encodeURIComponent(reference));
    const data = fields(response) ? response.data : undefined;
    if (
      !fields(data) ||
      !validId(data.id) ||
      !data.id.startsWith("ses") ||
      (reference !== undefined && data.id !== reference) ||
      (data.agent !== undefined && typeof data.agent !== "string")
    ) {
      this.#open.drop("unexpected OpenCode reply for the session");
      throw new OpenCodeError("Whaleshark could not read OpenCode's session.");
    }
    if (reference !== undefined && (!fields(data.location) || data.location.directory !== folder))
      throw new OpenCodeError("OpenCode could not find the session in this folder.", 404);
    this.#id = data.id;
    if (reference === undefined) this.#open.report({ type: "reference", reference: data.id });
    if (reference !== undefined) await this.#replace(this.#mode);
    if (data.agent === "plan") await http.empty(`/session/${data.id}/agent`, { agent: "build" });
  }

  async startTurn(text: string): Promise<void> {
    if (this.#closed) throw new Error(lostTouch);
    this.#late = 0;
    const turn: Turn = {
      id: "msg_" + randomUUID().replaceAll("-", ""),
      phase: "preparing",
      stopping: false,
      mapping: new OpenCodeTurn({
        log: this.#open.log,
        drop: (reason) => this.#drop(reason),
        report: (event) => {
          if (this.#turn !== turn) return;
          if (event.type === "turn-ended") {
            this.#released = turn.requests?.release();
            this.#turn = undefined;
            if (this.#settled) void this.#released?.then(this.#settled);
          }
          this.#server.http.report(event);
        },
      }),
    };
    turn.requests = new OpenCodeRequests(this.#open, this.#server.http, turn.mapping, (error) =>
      this.#fail(error, turn),
    );
    this.#turn = turn;
    try {
      if (this.#released) await this.#released;
      if (this.#switching) await this.#switching;
      if (this.closed) return;
      this.#preparing = Promise.resolve().then(() => this.#prepare());
      try {
        await this.#preparing;
      } finally {
        this.#preparing = undefined;
      }
      if (this.#switching) await this.#switching;
      if (this.#closed || this.#turn !== turn) return;
      if (turn.stopping) return turn.mapping.end({ outcome: "interrupted" });
      turn.phase = "submitted";
      turn.submittedAt = this.#clock.now();
      const answer = await this.#server.http.post(`/session/${this.#id}/prompt`, {
        id: turn.id,
        text,
      });
      const data = fields(answer) ? answer.data : undefined;
      if (this.#turn !== turn) return;
      if (
        fields(data) &&
        data.id === turn.id &&
        data.type === "user" &&
        data.sessionID === this.#id
      ) {
        turn.acknowledged = true;
        if (turn.stopping) this.#sendInterrupt(turn);
      } else if (answer !== undefined) this.#open.drop("unexpected OpenCode reply to the prompt");
    } catch (error) {
      if (
        !this.#id &&
        this.#open.reference &&
        error instanceof OpenCodeError &&
        error.status === 404
      ) {
        this.#turn = undefined;
        this.#open.report({ type: "conversation-gone" });
        void this.close();
      } else {
        if (turn.phase === "preparing" && error instanceof ModeRefused)
          this.#open.report({ type: "mode-refused", mode: this.#mode, text: refusal });
        this.#fail(error, turn);
      }
    }
  }

  interrupt(): void {
    const turn = this.#turn;
    if (!turn || turn.stopping || this.#closed) return;
    turn.stopping = true;
    void turn.requests?.release();
    if (turn.acknowledged || turn.phase === "running" || turn.phase === "enqueued")
      this.#sendInterrupt(turn);
  }

  answer(key: string, answer: Answer) {
    if (!this.closed && !this.#turn?.stopping) this.#turn?.requests?.answer(key, answer);
  }

  #sendInterrupt(turn: Turn): void {
    if (turn.interruptSent) return;
    turn.interruptSent = true;
    void this.#server.http
      .post(`/session/${this.#id}/interrupt?resume=false`, {})
      .then((answer) => {
        if (!fields(answer) || typeof answer.interrupted !== "boolean")
          this.#open.drop("unexpected OpenCode reply to interrupt");
      })
      .catch((error: unknown) => this.#fail(error, turn));
  }

  async #listen(stream: ReadableStream<Uint8Array>): Promise<void> {
    const { http } = this.#server;
    const retries = new Reconnects();
    let current: ReadableStream<Uint8Array> | undefined = stream;
    while (!this.#closed) {
      try {
        if (!current) {
          if (!retries.take(this.#clock.now())) return this.#fail(new OpenCodeError(lostTouch));
          this.#open.log(`Reconnecting to OpenCode for session ${this.#open.sessionId}`);
          current = await http.events();
          const turn = this.#turn;
          if (turn && turn.phase !== "preparing") this.#recover(turn);
        }
        await readEvents(
          current,
          (text) => this.#event(text),
          (bytes) => {
            this.#open.rawLog(`OpenCode event over 16 MiB (${bytes} bytes)`);
            this.#open.drop(`OpenCode event over 16 MiB (${bytes} bytes)`);
          },
        );
      } catch (error) {
        if (current && !current.locked) await current.cancel().catch(() => {});
        if (error instanceof OpenCodeError && error.message !== lostTouch) return this.#fail(error);
      }
      current = undefined;
    }
  }

  #flush(turn: Turn, recovery: Recovery): void {
    this.#clock.clearTimeout(recovery.timer);
    if (turn.recovery !== recovery || this.#turn !== turn) return;
    turn.recovery = undefined;
    for (const text of recovery.buffered) {
      if (this.#turn !== turn) break;
      this.#event(text, true);
    }
  }

  #recover(turn: Turn): void {
    if (turn.recovery) this.#flush(turn, turn.recovery);
    if (turn !== this.#turn) return;
    const recovery: Recovery = { buffered: [], bytes: 0 };
    turn.recovery = recovery;
    turn.recoverRequests = true;
    this.#recoverRequests(turn);
    void this.#rebuild(turn, recovery)
      .catch((error: unknown) => {
        if (turn.recovery === recovery || (error instanceof OpenCodeError && error.status === 401))
          this.#fail(error, turn);
      })
      .finally(() => this.#flush(turn, recovery));
  }

  #recoverRequests(turn: Turn) {
    if (!turn.recoverRequests || !this.#id || turn.phase === "submitted" || turn.stopping) return;
    turn.recoverRequests = false;
    void turn.requests
      ?.recover(this.#id, () => this.#turn === turn && !this.#closed && !turn.stopping)
      .catch((error: unknown) => this.#fail(error, turn));
  }

  async #rebuild(turn: Turn, recovery: Recovery): Promise<void> {
    const seen = new Set<string>();
    let interrupted = false;
    const messages: unknown[] = [];
    const budget = { remaining: maxEventBytes };
    let query = "order=desc&limit=200";
    while (messages.length < 1002) {
      const reply = await this.#server.http.get(`/session/${this.#id}/message?${query}`, budget);
      if (this.#turn !== turn || turn.recovery !== recovery) return;
      if (
        !fields(reply) ||
        !Array.isArray(reply.data) ||
        !reply.data.length ||
        reply.data.length > 200
      )
        break;
      const latest = reply.data[0];
      if (
        !messages.length &&
        (turn.phase === "enqueued" || turn.phase === "running") &&
        fields(latest) &&
        latest.type === "idle" &&
        latest.outcome === "interrupted" &&
        fields(latest.time) &&
        typeof latest.time.created === "number" &&
        turn.submittedAt !== undefined &&
        latest.time.created >= turn.submittedAt
      )
        interrupted = true;
      for (const message of reply.data) {
        if (fields(message) && message.type === "user") {
          if (message.id !== turn.id) {
            if (interrupted) turn.mapping.end({ outcome: "interrupted" });
            return;
          }
          this.#advance(turn, "running", fields(message.time) ? message.time.created : undefined);
          turn.mapping.rebuild(messages.reverse());
          return;
        }
        messages.push(message);
      }
      const cursor = fields(reply.cursor) ? reply.cursor.next : undefined;
      if (interrupted && !cursor) return turn.mapping.end({ outcome: "interrupted" });
      if (typeof cursor !== "string" || cursor.length > 4096 || !cursor || seen.has(cursor)) break;
      seen.add(cursor);
      query = "cursor=" + encodeURIComponent(cursor) + "&limit=200";
    }
    this.#open.drop("unexpected OpenCode reply to the message list");
  }

  #type = "";
  #drop(reason: string): void {
    this.#open.rawLog("OpenCode dropped " + this.#type);
    this.#open.drop(reason);
  }

  #advance(turn: Turn, phase: "enqueued" | "running", created?: unknown) {
    if (typeof created === "number") turn.enqueuedAt ??= created;
    turn.phase = phase;
    this.#recoverRequests(turn);
    if (turn.stopping) this.#sendInterrupt(turn);
  }

  #replayedReply(id: unknown, created: unknown) {
    if (!validId(id) || typeof created !== "number") return false;
    if (this.#replyEvents.get(id) === created) return true;
    if (this.#replyEvents.size >= maxTurnRequests) {
      const oldest = this.#replyEvents.keys().next().value;
      if (oldest !== undefined) this.#replyEvents.delete(oldest);
    }
    this.#replyEvents.set(id, created);
    return false;
  }

  #event(text: string, replay = false): void {
    if (this.#closed) return;
    const { http } = this.#server;
    const value = http.parse(text);
    if (!replay) {
      if (fields(value) && (value.type === "form.replied" || value.type === "session.permissions"))
        this.#open.rawLog("OpenCode " + value.type);
      else if (
        fields(value) &&
        fields(value.data) &&
        typeof value.type === "string" &&
        value.type.endsWith(".delta")
      )
        this.#open.rawLog(
          JSON.stringify({ ...value, data: { ...value.data, delta: "[streamed]" } }),
        );
      else this.#open.rawLog(value === undefined ? http.scrub(text) : JSON.stringify(value));
    }
    if (value === undefined) return;
    if (!fields(value) || typeof value.type !== "string" || !fields(value.data))
      return this.#open.drop("an invalid OpenCode event");
    const { type, data } = value;
    this.#type = /^[a-z.-]{1,64}$/.test(type) ? type : "unknown";
    if (type === "server.connected" || type === "session.permissions") return;
    const payload = type === "form.created" ? data.form : data;
    if (!fields(payload) || !this.#id || payload.sessionID !== this.#id)
      return this.#drop("an OpenCode event for another session");
    const turn = this.#turn;
    if (!turn) {
      this.#open.rawLog("OpenCode dropped " + this.#type);
      if (++this.#late === 1)
        this.#open.log(
          `OpenCode sent events after the turn ended for session ${this.#open.sessionId}`,
        );
      return;
    }
    if (turn.phase === "submitted" || turn.phase === "enqueued") {
      if (type === "session.inbox.enqueued" && data.inboxID === turn.id)
        return this.#advance(turn, "enqueued", value.created);
      if (type === "session.inbox.delivered" && data.inboxID === turn.id)
        return this.#advance(turn, "running", value.created);
      if (type === "session.execution.started" && turn.phase === "enqueued")
        return this.#advance(turn, "running");
    }
    if (
      (turn.phase === "running" || turn.phase === "enqueued") &&
      [
        "permission.asked",
        "permission.replied",
        "form.created",
        "form.replied",
        "form.cancelled",
      ].includes(type)
    ) {
      if (
        turn.enqueuedAt !== undefined &&
        typeof value.created === "number" &&
        value.created < turn.enqueuedAt
      )
        return;
      if (
        type !== "permission.asked" &&
        type !== "form.created" &&
        this.#replayedReply(value.id, value.created)
      )
        return;
      return turn.requests?.event(type, payload, this.#id, turn.stopping);
    }
    if (turn.recovery) {
      const recovery = turn.recovery;
      recovery.bytes += Buffer.byteLength(text);
      if (recovery.bytes <= maxEventBytes && type !== "session.execution.interrupted") {
        recovery.buffered.push(text);
        recovery.timer ??= this.#clock.setTimeout(() => this.#flush(turn, recovery), 1000);
        return;
      }
      this.#flush(turn, recovery);
      if (this.#turn !== turn) return;
    }
    if (
      turn.phase !== "running" &&
      !(
        turn.phase === "enqueued" &&
        (type === "session.idle" || type === "session.execution.interrupted")
      )
    )
      return this.#drop("an OpenCode event before the turn");
    turn.mapping.event(type, data, replay);
  }

  #fail(error: unknown, turn = this.#turn): void {
    if (this.#closed) return;
    if (turn !== this.#turn && !(error instanceof OpenCodeError && error.status === 401)) return;
    this.#failure = error instanceof OpenCodeError ? error.message : lostTouch;
    this.#closed = true;
    void this.close();
  }

  #finishFailure(): void {
    if (this.#failure === undefined || !this.#turn) return;
    this.#turn.mapping.end(
      this.#turn.stopping
        ? { outcome: "interrupted" }
        : { outcome: "failed", error: this.#failure },
    );
  }

  exited(exit: ProcessExit): void {
    this.#closed = true;
    this.#settled?.();
    this.#finishFailure();
    this.#turn = undefined;
    this.#server.http.report({ type: "exited", ...exit });
  }

  close(): Promise<void> {
    this.#closing ??= this.#close();
    return this.#closing;
  }

  async #close(): Promise<void> {
    if (this.#turn && !this.#closed && !this.#turn.stopping) {
      await new Promise<void>((resolve) => {
        const timer = this.#clock.setTimeout(resolve, 1000);
        this.#settled = () => {
          this.#clock.clearTimeout(timer);
          resolve();
        };
        this.interrupt();
      });
    }
    this.#closed = true;
    this.#server.http.close();
    await this.#server.process.close();
    this.#finishFailure();
  }

  get closed(): boolean {
    return this.#closed || this.#closing !== undefined;
  }
}

type Connect = (
  signal: AbortSignal,
  onExit: (exit: ProcessExit) => void,
) => Promise<OpenCodeSession>;

class OpenCodeAdapterSession implements AdapterSession {
  readonly #open: AdapterOpenOptions;
  readonly #connect: Connect;
  #connection?: OpenCodeSession;
  #mode: PermissionMode;
  #starting?: { abort: AbortController; ready: Promise<OpenCodeSession> };
  #closing?: Promise<void>;

  constructor(open: AdapterOpenOptions, connect: Connect) {
    this.#open = open;
    this.#connect = connect;
    this.#mode = open.mode;
  }

  async startTurn(text: string): Promise<void> {
    if (this.#closing) throw new Error(lostTouch);
    if (!this.#connection) {
      const abort = new AbortController();
      const ready = this.#connect(abort.signal, (exit) => this.#connection?.exited(exit));
      this.#starting = { abort, ready };
      try {
        this.#connection = await ready;
        void this.#connection.setMode(this.#mode);
      } catch (error) {
        if (!abort.signal.aborted) throw error;
        if (!this.#closing) this.#open.report({ type: "turn-ended", outcome: "interrupted" });
        return;
      } finally {
        this.#starting = undefined;
      }
      if (this.#closing) return;
    }
    return this.#connection.startTurn(text);
  }

  interrupt(): void {
    this.#starting?.abort.abort();
    this.#connection?.interrupt();
  }

  close(): Promise<void> {
    this.#closing ??= this.#close();
    return this.#closing;
  }

  async #close(): Promise<void> {
    if (this.#starting) {
      this.#starting.abort.abort();
      await this.#starting.ready.catch(() => {});
    }
    await this.#connection?.close();
  }

  async setMode(mode: PermissionMode): Promise<ModeSwitch> {
    if (this.#closing) return { outcome: "failed", text: lostTouch };
    if (this.#connection) return this.#connection.setMode(mode);
    this.#mode = mode;
    return { outcome: "switched" };
  }
  async setModel(): Promise<ModelSwitch> {
    return {
      outcome: "refused",
      text: "OpenCode does not switch its model through Whaleshark yet.",
    };
  }
  answer(key: string, answer: Answer): void {
    this.#connection?.answer(key, answer);
  }
  steer(): void {}
  compact(): void {}
}
