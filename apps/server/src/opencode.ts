import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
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
    permissionModes: [{ mode: "full-access", enforcedBy: "agent" }],
    capabilities: {
      steer: false,
      models: false,
      compact: false,
      contextUsage: false,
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
      const version = await readProgramVersion({
        ...program,
        cwd: open.folder,
        env: open.env,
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
      let session: OpenCodeSession;
      const server = await startOpenCode(program, open, clock, (exit) => session.exited(exit));
      session = new OpenCodeSession(open, server, clock);
      return session;
    },
  };
}

type Turn = {
  id: string;
  phase: "preparing" | "submitted" | "enqueued" | "running";
  mapping: OpenCodeTurn;
  stopping: boolean;
  interruptSent?: boolean;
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

export class OpenCodeSession implements AdapterSession {
  readonly #open: AdapterOpenOptions;
  readonly #server: PrivateServer;
  readonly #clock: SessionClock;
  #id: string | undefined;
  #turn: Turn | undefined;
  #closed = false;
  #late = 0;
  #closing: Promise<void> | undefined;
  #settled: (() => void) | undefined;

  constructor(open: AdapterOpenOptions, server: PrivateServer, clock: SessionClock) {
    this.#open = open;
    this.#server = server;
    this.#clock = clock;
    void this.#listen(server.events);
  }

  async #prepare(): Promise<void> {
    if (this.#id) return;
    const { http } = this.#server;
    const { reference, folder } = this.#open;
    const response =
      reference === undefined
        ? await http.post("/session", {
            location: { directory: folder },
            permissions: [{ action: "*", resource: "*", effect: "allow" }],
          })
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
    this.#id = data.id;
    if (reference === undefined) this.#open.report({ type: "reference", reference: data.id });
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
            this.#turn = undefined;
            this.#settled?.();
          }
          this.#server.http.report(event);
        },
      }),
    };
    this.#turn = turn;
    try {
      await this.#prepare();
      if (this.#closed || this.#turn !== turn) return;
      if (turn.stopping) return turn.mapping.end({ outcome: "interrupted" });
      turn.phase = "submitted";
      const answer = await this.#server.http.post(`/session/${this.#id}/prompt`, {
        id: turn.id,
        text,
      });
      const data = fields(answer) ? answer.data : undefined;
      if (
        !fields(data) ||
        data.id !== turn.id ||
        data.type !== "user" ||
        data.sessionID !== this.#id
      ) {
        this.#open.drop("unexpected OpenCode reply to the prompt");
      } else if (turn.phase === "submitted") turn.phase = "enqueued";
      if (this.#turn === turn && turn.stopping) this.#sendInterrupt(turn);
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
      } else this.#fail(error, turn);
    }
  }

  interrupt(): void {
    const turn = this.#turn;
    if (!turn || turn.stopping || this.#closed) return;
    turn.stopping = true;
    if (turn.phase === "running" || turn.phase === "enqueued") this.#sendInterrupt(turn);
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
          if (turn && turn.phase !== "preparing") await this.#rebuild(turn);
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

  async #rebuild(turn: Turn): Promise<void> {
    const messages: unknown[] = [];
    const budget = { remaining: maxEventBytes };
    let query = "order=desc&limit=200";
    while (messages.length < 1002) {
      const reply = await this.#server.http.get(`/session/${this.#id}/message?${query}`, budget);
      if (this.#turn !== turn) return;
      if (
        !fields(reply) ||
        !Array.isArray(reply.data) ||
        !reply.data.length ||
        reply.data.length > 200
      )
        break;
      for (const message of reply.data) {
        if (fields(message) && message.type === "user") {
          if (message.id !== turn.id) return;
          turn.phase = "running";
          turn.mapping.rebuild(messages.reverse());
          return;
        }
        messages.push(message);
      }
      const cursor = fields(reply.cursor) ? reply.cursor.next : undefined;
      if (typeof cursor !== "string" || cursor.length > 4096 || !cursor) break;
      query = "cursor=" + encodeURIComponent(cursor) + "&limit=200";
    }
    this.#open.drop("unexpected OpenCode reply to the message list");
  }

  #type = "";
  #drop(reason: string): void {
    this.#open.rawLog("OpenCode dropped " + this.#type);
    this.#open.drop(reason);
  }

  #event(text: string): void {
    if (this.#closed) return;
    const { http } = this.#server;
    this.#open.rawLog(http.scrub(text));
    const value = http.parse(text);
    if (value === undefined) return;
    if (!fields(value) || typeof value.type !== "string" || !fields(value.data))
      return this.#open.drop("an invalid OpenCode event");
    const { type, data } = value;
    this.#type = /^[a-z.-]{1,64}$/.test(type) ? type : "unknown";
    if (type === "server.connected") return;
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
    if (
      type === "session.inbox.enqueued" &&
      data.inboxID === turn.id &&
      (turn.phase === "submitted" || turn.phase === "enqueued")
    ) {
      turn.phase = "enqueued";
      return;
    }
    if (type === "session.execution.started" && turn.phase === "enqueued") {
      turn.phase = "running";
      return;
    }
    if (turn.phase !== "running" && !(turn.phase === "enqueued" && type === "session.idle")) {
      return this.#drop("an OpenCode event before the turn");
    }
    if (type === "permission.asked" || type === "form.created") {
      if (!validId(payload.id)) return this.#open.drop("an invalid OpenCode request");
      const permission = type === "permission.asked";
      this.#open.log(
        permission ? "Rejected an OpenCode permission request" : "Cancelled an OpenCode form",
      );
      const path = `/session/${this.#id}`;
      const reply = permission
        ? http.empty(`${path}/permission/${payload.id}/reply`, { decision: "reject" })
        : http.empty(`${path}/form/${payload.id}`);
      void reply.catch((error: unknown) => this.#fail(error, turn));
      return;
    }
    turn.mapping.event(type, data);
  }

  #fail(error: unknown, turn = this.#turn): void {
    if (this.#closed || turn !== this.#turn) return;
    const message = error instanceof OpenCodeError ? error.message : lostTouch;
    turn?.mapping.end(
      turn.stopping ? { outcome: "interrupted" } : { outcome: "failed", error: message },
    );
    void this.close();
  }

  exited(exit: ProcessExit): void {
    this.#closed = true;
    this.#settled?.();
    this.#server.http.report({ type: "exited", ...exit });
  }

  close(): Promise<void> {
    this.#closing ??= this.#close();
    return this.#closing;
  }

  async #close(): Promise<void> {
    if (this.#turn && !this.#closed && !this.#turn.stopping) {
      await new Promise<void>((resolve) => {
        const timer = this.#clock.setTimeout(resolve, 2000);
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
  }

  async setMode(): Promise<ModeSwitch> {
    return this.#closed || this.#closing
      ? { outcome: "failed", text: lostTouch }
      : { outcome: "switched" };
  }
  async setModel(): Promise<ModelSwitch> {
    return {
      outcome: "refused",
      text: "OpenCode does not switch its model through Whaleshark yet.",
    };
  }
  answer(): void {}
  steer(): void {}
  compact(): void {}
}
