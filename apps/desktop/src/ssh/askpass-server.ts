import { isRecord } from "../record.ts";
import { linux, type Platform } from "../platform";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  accessSync,
  constants,
  lstatSync,
  unlinkSync,
  statSync,
  chmodSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { isAbsolute, join } from "node:path";
import { questionExpired, questionTimeoutMs } from "./askpass-protocol";
import type { FailureOutcome } from "../server-state";
import type { Askpass } from "./command";
import { maxEntries, type MachineEntry } from "./entry";
import { notTheListedOne } from "./failure";
import { hasFingerprint } from "./known-keys";
import { ensurePrivateFolder, maxControlPathBytes } from "./private-folder";
import { plainText } from "./text";

type Question =
  | { kind: "password" | "passphrase" | "question" | "confirm" | "information" }
  | { kind: "host-key"; keyType: string; fingerprint: string }
  | { kind: "tailscale"; address: string };

export type Prompt = Question & { id: string; machine: string; text: string };

export interface PromptPage {
  show(prompt: Prompt | null): void;
  open(address: string): void;
}

interface Attempt {
  entry: MachineEntry;
  page: PromptPage;
  count: number;
  pause(paused: boolean): void;
  /** `outcome` is for an end that the person cannot answer. */
  cancel(message: string, outcome?: FailureOutcome): void;
}

/** An `ssh` starts the helper long before this. */
const leadMs = 60_000;

interface Pending {
  attempt: Attempt;
  prompt: Prompt;
  socket?: Socket;
  timer: ReturnType<typeof setTimeout>;
}

/** One way for an `ssh` to a computer, which its `ProxyCommand` leads to. */
export interface Lead {
  askpass: Askpass;
  end(): void;
}

export interface SignIn {
  askpass: Askpass;
  banner(address: string): void;
  end(): void;
}

function question(text: string, hint: unknown): Question | undefined {
  if (
    /authenticity of host|key fingerprint is|continue connecting|REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(
      text,
    )
  ) {
    const key =
      /^([\w-]+) key fingerprint is:? (SHA256:[A-Za-z0-9+/]{43}|MD5:(?:[a-f0-9]{2}:){15}[a-f0-9]{2})\.?$/m.exec(
        text,
      );
    if (
      !key ||
      !/^The authenticity of host '.+' can't be established\.\n/.test(text) ||
      !/\nAre you sure you want to continue connecting \(yes\/no(?:\/\[fingerprint\])?\)\?\s*$/.test(
        text,
      ) ||
      text.match(/SHA256:|MD5:/g)?.length !== 1 ||
      text.match(/authenticity of host/gi)?.length !== 1 ||
      text.match(/key fingerprint is/gi)?.length !== 1 ||
      text.match(/continue connecting/gi)?.length !== 1 ||
      /REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(text)
    )
      return;
    return { kind: "host-key", keyType: key[1], fingerprint: key[2] };
  }
  if (hint === "confirm") return { kind: "confirm" };
  if (hint === "none") return { kind: "information" };
  if (/passphrase/i.test(text)) return { kind: "passphrase" };
  if (/password:$/i.test(text.trim())) return { kind: "password" };
  return { kind: "question" };
}

function parseLine(bytes: Buffer) {
  try {
    const data: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!isRecord(data)) return;
    const { token, prompt, kind, lead } = data;
    if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return;
    if (lead === true && Object.keys(data).length === 2) return { token, isLead: true as const };
    if (
      typeof prompt !== "string" ||
      !prompt ||
      Buffer.byteLength(prompt) > 4096 ||
      /\p{Cs}/u.test(prompt) ||
      (kind !== undefined && kind !== "confirm" && kind !== "none") ||
      Object.keys(data).length !== (kind === undefined ? 2 : 3)
    )
      return;
    return { token, text: prompt, kind };
  } catch {
    return;
  }
}

async function prepareSocket(folder: string, path: string, uid: number): Promise<boolean> {
  const original = lstatSync(path, { throwIfNoEntry: false });
  if (!original) return true;
  if (!original.isSocket() || original.uid !== uid) return false;
  const abandoned = await new Promise<boolean>((resolve) => {
    const probe = connect(path);
    probe.once("connect", () => {
      probe.destroy();
      resolve(false);
    });
    probe.once("error", (error: NodeJS.ErrnoException) => resolve(error.code === "ECONNREFUSED"));
  });
  if (!abandoned) return false;
  const directory = lstatSync(folder);
  if (!directory.isDirectory() || directory.uid !== uid || (directory.mode & 0o777) !== 0o700)
    return false;
  const current = lstatSync(path);
  if (current.dev !== original.dev || current.ino !== original.ino) return false;
  unlinkSync(path);
  return true;
}

export class AskpassServer {
  #server = createServer((socket) => this.#receive(socket));
  #reading = new Set<Socket>();
  #attempts = new Map<string, Attempt>();
  #leads = new Map<string, (socket: Socket) => void>();
  #queue: Pending[] = [];
  #paths?: Pick<Askpass, "program" | "socket">;
  #page?: PromptPage;
  #closed = false;
  #opening?: AbortController;

  async listen(
    folder: string,
    executable: string,
    helper: string,
    platform: Platform = linux,
  ): Promise<boolean> {
    if (!platform.sshMultiplexing) {
      try {
        const paths = await platform.listen(this.#server, helper);
        if (this.#closed || !paths) {
          this.close();
          return false;
        }
        this.#paths = paths;
        this.#server.on("error", () => this.close());
        return true;
      } catch {
        this.close();
        return false;
      }
    }
    const uid = process.getuid?.() ?? 0;
    const socket = join(folder, "askpass.sock");
    const program = join(folder, "askpass");
    if (
      !isAbsolute(socket) ||
      Buffer.byteLength(socket) > maxControlPathBytes ||
      [executable, helper].some((path) => !isAbsolute(path) || /['\r\n]/.test(path)) ||
      !ensurePrivateFolder(folder, uid).ok
    )
      return false;
    const claim = createServer((peer) => peer.destroy());
    this.#opening = new AbortController();
    const { signal } = this.#opening;
    try {
      accessSync(executable, constants.X_OK);
      accessSync(helper, constants.R_OK);
      if (!statSync(helper).isFile()) return false;
      const { dev, ino } = lstatSync(folder, { bigint: true });
      // Linux releases an abstract socket on process exit, even after a crash.
      await once(claim.listen(`\0whaleshark-askpass/${dev}/${ino}`), "listening", { signal });
      if (!(await prepareSocket(folder, socket, uid)) || signal.aborted) return false;
      await once(this.#server.listen(socket), "listening", { signal });
      if (signal.aborted) return false;
      this.#server.on("error", () => this.close());
      chmodSync(socket, 0o600);
      const temporary = program + "." + randomBytes(8).toString("hex");
      writeFileSync(
        temporary,
        `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec '${executable}' '${helper}' "$@"\n`,
        { mode: 0o700, flag: "wx" },
      );
      renameSync(temporary, program);
      this.#paths = { program, socket };
      return true;
    } catch {
      this.close();
      return false;
    } finally {
      claim.close();
    }
  }

  attach(page?: PromptPage): void {
    if (this.#queue.length) this.#page?.show(null);
    this.#page = undefined;
    for (const attempt of this.#attempts.values()) attempt.cancel("Cancelled");
    this.#page = page;
  }

  close(): void {
    this.#closed = true;
    this.#opening?.abort();
    this.attach();
    this.#paths = undefined;
    this.#leads.clear();
    for (const socket of this.#reading) socket.destroy();
    if (this.#server.listening) this.#server.close();
  }

  begin(
    entry: MachineEntry,
    pause: Attempt["pause"],
    cancel: Attempt["cancel"],
  ): SignIn | undefined {
    if (!this.#paths || !this.#page) return;
    const token = randomBytes(32).toString("hex");
    const attempt: Attempt = { entry, page: this.#page, count: 0, pause, cancel };
    this.#attempts.set(token, attempt);
    return {
      askpass: { ...this.#paths, token },
      banner: (address) => {
        if (this.#attempts.has(token))
          this.#enqueue(attempt, { kind: "tailscale", address }, address);
      },
      end: () => {
        this.#attempts.delete(token);
        for (const item of [...this.#queue].reverse()) {
          if (item.attempt === attempt) this.#remove(item);
        }
      },
    };
  }

  /** Hands over the paused socket of the one helper that comes with the token. */
  lead(start: (socket: Socket) => void): Lead | undefined {
    if (!this.#paths) return;
    const token = randomBytes(32).toString("hex");
    const end = () => {
      clearTimeout(timer);
      this.#leads.delete(token);
    };
    const timer = setTimeout(end, leadMs);
    this.#leads.set(token, start);
    return { askpass: { ...this.#paths, token }, end };
  }

  #receive(socket: Socket): void {
    socket.on("error", () => socket.destroy());
    if (!this.#paths || this.#reading.size >= maxEntries) {
      socket.destroy();
      return;
    }
    this.#reading.add(socket);
    const timer = setTimeout(() => socket.destroy(), 5000);
    const done = () => {
      clearTimeout(timer);
      this.#reading.delete(socket);
    };
    socket.once("close", done);
    let bytes: Buffer = Buffer.alloc(0);
    const read = (chunk: Buffer) => {
      bytes = Buffer.concat([bytes, chunk]);
      const newline = bytes.indexOf(10);
      if (newline < 0 ? bytes.length >= 8192 : newline >= 8192) return socket.destroy();
      if (newline < 0) return;
      done();
      socket.off("data", read);
      const data = parseLine(bytes.subarray(0, newline));
      const rest = bytes.subarray(newline + 1);
      bytes = Buffer.alloc(0);
      if (data && "isLead" in data) {
        const start = this.#leads.get(data.token);
        if (!start) return socket.destroy();
        this.#leads.delete(data.token);
        socket.pause();
        if (rest.length) socket.unshift(rest);
        return start(socket);
      }
      if (!data || rest.length) return socket.destroy();
      const attempt = this.#attempts.get(data.token);
      if (!attempt) return socket.destroy();
      const shape = question(data.text, data.kind);
      if (!shape) {
        socket.destroy();
        return attempt.cancel("The host key question was incomplete or ambiguous.");
      }
      const { expected } = attempt.entry;
      if (
        shape.kind === "host-key" &&
        expected &&
        !expected.hostKeys.some((key) => hasFingerprint(key, shape.fingerprint))
      ) {
        socket.destroy();
        const outcome = notTheListedOne(expected.name);
        return attempt.cancel(outcome.message, outcome);
      }
      this.#enqueue(attempt, shape, plainText(data.text), socket);
    };
    socket.on("data", read);
  }

  #enqueue(attempt: Attempt, shape: Question, text: string, socket?: Socket): void {
    for (const previous of this.#queue.filter(
      (item) =>
        item.attempt === attempt &&
        (item.prompt.kind === "information" || item.prompt.kind === "tailscale"),
    )) {
      this.#remove(previous);
    }
    if (++attempt.count > 8) {
      socket?.destroy();
      return attempt.cancel(`${attempt.entry.name} asked too many questions`);
    }
    const prompt = {
      ...shape,
      id: randomBytes(16).toString("hex"),
      machine: attempt.entry.id,
      text,
    };
    const expire = () => attempt.cancel("The question timed out");
    const item: Pending = {
      prompt,
      attempt,
      socket,
      timer: setTimeout(expire, questionTimeoutMs),
    };
    socket?.once("data", (chunk: Buffer) => {
      if (chunk.equals(questionExpired) && this.#queue.includes(item)) expire();
      else socket.destroy();
    });
    socket?.once("close", () => {
      if (!this.#queue.includes(item)) return;
      if (shape.kind === "information") this.#remove(item);
      else attempt.cancel("Cancelled");
    });
    this.#queue.push(item);
    attempt.pause(true);
    if (this.#queue.length === 1) attempt.page.show(prompt);
  }

  #remove(item: Pending, reply = '{"cancel":true}\n'): void {
    const index = this.#queue.indexOf(item);
    this.#queue.splice(index, 1);
    clearTimeout(item.timer);
    if (item.socket && !item.socket.destroyed) item.socket.end(reply, () => item.socket?.destroy());
    if (!this.#queue.some((other) => other.attempt === item.attempt)) item.attempt.pause(false);
    if (index === 0 && this.#page === item.attempt.page)
      this.#page.show(this.#queue[0]?.prompt ?? null);
  }

  respond(
    page: PromptPage,
    action: "answer" | "cancel" | "open",
    machine: unknown,
    id: unknown,
    value?: unknown,
  ): void {
    const item = this.#queue[0];
    if (
      !item ||
      page !== this.#page ||
      page !== item.attempt.page ||
      item.socket?.destroyed ||
      machine !== item.prompt.machine ||
      id !== item.prompt.id
    )
      return;
    const { prompt, attempt } = item;
    if (action === "cancel") return attempt.cancel("Cancelled");
    if (action === "open") {
      if (prompt.kind === "tailscale") page.open(prompt.address);
      return;
    }
    if (
      prompt.kind === "information" ||
      prompt.kind === "tailscale" ||
      (prompt.kind === "host-key" && value !== "yes") ||
      (prompt.kind === "confirm" && value !== "") ||
      typeof value !== "string" ||
      Buffer.byteLength(value) > 1022 ||
      /[\0\r\n]|\p{Cs}/u.test(value)
    )
      return;
    const reply = JSON.stringify({ answer: value }) + "\n";
    if (Buffer.byteLength(reply) <= 4096) this.#remove(item, reply);
  }
}
