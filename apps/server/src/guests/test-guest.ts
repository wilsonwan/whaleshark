import { setTimeout as sleep } from "node:timers/promises";
import type { ProtocolClient } from "../test-support.ts";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { request, type IncomingMessage, type OutgoingHttpHeaders } from "node:http";
import { connect, type Socket } from "node:net";
import type { Line } from "./program/links.ts";

/** A browser, or somebody who plays one, at the address of the guest links. */
export class TestGuest {
  readonly port: number;
  readonly #cookies = new Map<string, string>();
  readonly #open: IncomingMessage[] = [];

  constructor(port: number) {
    this.port = port;
  }

  get origin(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  get cookie(): string {
    return [...this.#cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  set cookie(text: string) {
    this.#cookies.clear();
    for (const pair of text.split("; ")) {
      const at = pair.indexOf("=");
      if (at > 0) this.#cookies.set(pair.slice(0, at), pair.slice(at + 1));
    }
  }

  async send(
    method: string,
    path: string,
    { headers = {}, body }: { headers?: OutgoingHttpHeaders; body?: string | undefined } = {},
  ): Promise<IncomingMessage> {
    const asked = request({
      host: "127.0.0.1",
      port: this.port,
      method,
      path,
      headers,
      agent: false,
    });
    asked.end(body);
    const [response] = (await once(asked, "response")) as [IncomingMessage];
    response.on("error", () => {});
    for (const text of response.headers["set-cookie"] ?? []) {
      const [pair = ""] = text.split(";");
      const at = pair.indexOf("=");
      this.#cookies.set(pair.slice(0, at), pair.slice(at + 1));
    }
    return response;
  }

  /** What the page itself sends. A header that is undefined is left out. */
  async post(
    path: string,
    body: unknown,
    headers: Record<string, string | undefined> = {},
  ): Promise<{ status: number; headers: IncomingMessage["headers"]; body: string }> {
    const all: Record<string, string | undefined> = {
      "Content-Type": "application/json",
      Origin: this.origin,
      "Sec-Fetch-Site": "same-origin",
      ...(this.cookie && { Cookie: this.cookie }),
      ...headers,
    };
    const response = await this.send("POST", path, {
      headers: Object.fromEntries(Object.entries(all).filter(([, value]) => value !== undefined)),
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    return {
      status: response.statusCode ?? 0,
      headers: response.headers,
      body: await readAll(response),
    };
  }

  /** Follows the session of a link as its page does. */
  async watch(id: string, more: object = {}): Promise<Watched> {
    const response = await this.send("POST", "/watch", {
      headers: {
        "Content-Type": "application/json",
        Origin: this.origin,
        "Sec-Fetch-Site": "same-origin",
        Cookie: this.cookie,
      },
      body: JSON.stringify({ id, ...more }),
    });
    this.#open.push(response);
    return new Watched(response);
  }

  close(): void {
    for (const response of this.#open.splice(0)) response.destroy();
  }
}

async function readAll(response: IncomingMessage): Promise<string> {
  let text = "";
  for await (const chunk of response.setEncoding("utf8")) text += String(chunk);
  return text;
}

/** The lines that one page of a guest was sent. */
export class Watched {
  readonly response: IncomingMessage;
  readonly lines: (Line | { kind: "alive" })[] = [];
  readonly #listeners = new Set<() => void>();
  over = false;

  constructor(response: IncomingMessage) {
    this.response = response;
    let held = "";
    response.setEncoding("utf8").on("data", (chunk: string) => {
      const lines = (held + chunk).split("\n");
      held = lines.pop() ?? "";
      this.lines.push(...lines.map((line) => JSON.parse(line) as Line));
      this.#heard();
    });
    response.on("close", () => {
      this.over = true;
      this.#heard();
    });
  }

  get status(): number {
    return this.response.statusCode ?? 0;
  }

  /** The text of every item it was sent, in the order it came. */
  get texts(): string[] {
    return this.lines.flatMap((line) =>
      "items" in line ? line.items.map(({ text }) => text) : [],
    );
  }

  #heard(): void {
    for (const listener of this.#listeners) listener();
  }

  until(check: () => boolean, what = "a line", timeoutMs = 10_000): Promise<void> {
    if (check()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        this.#listeners.delete(look);
      };
      const look = () => {
        if (!check()) return;
        done();
        resolve();
      };
      const timer = setTimeout(() => {
        done();
        reject(
          new Error(`Waited for ${what}, and got ${JSON.stringify(this.lines).slice(0, 2000)}`),
        );
      }, timeoutMs);
      this.#listeners.add(look);
    });
  }

  has(text: string): Promise<void> {
    return this.until(() => this.texts.some((each) => each.includes(text)), text);
  }
}

/** A connection on which a test says anything it likes. */
export async function rawGuest(port: number): Promise<{ socket: Socket; heard: () => string }> {
  const socket = connect(port, "127.0.0.1");
  let heard = "";
  socket.setEncoding("latin1").on("data", (chunk: string) => (heard += chunk));
  socket.on("error", () => {});
  await once(socket, "connect");
  return { socket, heard: () => heard };
}

export const secretOf = () => randomBytes(32).toString("base64url");
export const idOf = () => randomBytes(12).toString("base64url");
export const hashed = (text: string) => createHash("sha256").update(text).digest("base64");

/** How long a small question of the person takes, in milliseconds, sorted. */
export async function answersOf(client: ProtocolClient, ms: number): Promise<number[]> {
  const times: number[] = [];
  for (const end = performance.now() + ms; performance.now() < end;) {
    const asked = performance.now();
    await client.client.call("ping");
    times.push(performance.now() - asked);
    await sleep(5);
  }
  return times.sort((a, b) => a - b);
}
/** The answer that this share of them was faster than. */
export const at = (times: number[], share: number) =>
  times[Math.floor((times.length - 1) * share)] ?? 0;
