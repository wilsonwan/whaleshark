import { randomBytes } from "node:crypto";
import { accessSync, constants, statSync, chmodSync, renameSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { isAbsolute, join } from "node:path";
import type { Askpass } from "./command";
import { maxEntries, type MachineEntry } from "./entry";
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
  cancel(message: string): void;
}

interface Pending {
  attempt: Attempt;
  prompt: Prompt;
  socket?: Socket;
  timer: ReturnType<typeof setTimeout>;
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
    const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    const { token, prompt, kind } = data;
    if (
      typeof token !== "string" ||
      !/^[a-f0-9]{64}$/.test(token) ||
      typeof prompt !== "string" ||
      !prompt ||
      Buffer.byteLength(prompt) > 4096 ||
      /\p{Cs}/u.test(prompt) ||
      (kind !== undefined && kind !== "confirm" && kind !== "none") ||
      Object.keys(data).length !== (kind === undefined ? 2 : 3)
    )
      return;
    return { token, text: plainText(prompt), kind };
  } catch {
    return;
  }
}

export class AskpassServer {
  #server = createServer((socket) => this.#receive(socket));
  #reading = new Set<Socket>();
  #attempts = new Map<string, Attempt>();
  #queue: Pending[] = [];
  #paths?: Pick<Askpass, "program" | "socket">;
  #page?: PromptPage;

  async listen(folder: string, executable: string, helper: string): Promise<boolean> {
    const socket = join(folder, "askpass.sock");
    const program = join(folder, "askpass");
    if (
      !isAbsolute(socket) ||
      Buffer.byteLength(socket) > maxControlPathBytes ||
      [executable, helper].some((path) => !isAbsolute(path) || /['\r\n]/.test(path)) ||
      !ensurePrivateFolder(folder, process.getuid?.() ?? 0).ok
    )
      return false;
    try {
      accessSync(executable, constants.X_OK);
      accessSync(helper, constants.R_OK);
      if (!statSync(helper).isFile()) return false;
      await new Promise<void>((resolve, reject) => {
        this.#server.once("error", reject);
        this.#server.listen(socket, () => {
          this.#server.off("error", reject);
          resolve();
        });
      });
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
    }
  }

  attach(page?: PromptPage): void {
    if (this.#queue.length) this.#page?.show(null);
    this.#page = undefined;
    for (const attempt of this.#attempts.values()) attempt.cancel("Cancelled");
    this.#page = page;
  }

  close(): void {
    this.attach();
    this.#paths = undefined;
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
    socket.on("data", (chunk: Buffer) => {
      if (!this.#reading.has(socket) || bytes.length + chunk.length > 8192) return socket.destroy();
      bytes = Buffer.concat([bytes, chunk]);
      const newline = bytes.indexOf(10);
      if (newline < 0) {
        if (bytes.length === 8192) socket.destroy();
        return;
      }
      done();
      if (newline !== bytes.length - 1) return socket.destroy();
      const data = parseLine(bytes);
      bytes = Buffer.alloc(0);
      if (!data) return socket.destroy();
      const attempt = this.#attempts.get(data.token);
      if (!attempt) return socket.destroy();
      const shape = question(data.text, data.kind);
      if (!shape) {
        socket.destroy();
        return attempt.cancel("The host key question was incomplete or ambiguous.");
      }
      this.#enqueue(attempt, shape, data.text, socket);
    });
  }

  #enqueue(attempt: Attempt, shape: Question, text: string, socket?: Socket): void {
    for (const previous of this.#queue.filter(
      (item) => item.attempt === attempt && item.prompt.kind === "information",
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
    const item: Pending = {
      prompt,
      attempt,
      socket,
      timer: setTimeout(() => attempt.cancel("The question timed out"), 600_000),
    };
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
