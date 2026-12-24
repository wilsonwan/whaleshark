import { setTimeout as sleep } from "node:timers/promises";
import type { ProtocolClient } from "../test-support.ts";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { request, type IncomingMessage, type OutgoingHttpHeaders } from "node:http";
import { connect, type Socket } from "node:net";
import type { Line } from "./program/links.ts";

let addresses = 0;
/** Another address of this computer each time, so that each browser of a test has its own. */
const nextAddress = () => `127.1.${++addresses >> 8}.${addresses & 255}`;

/** A browser, or somebody who plays one, at the address of the guest links. */
export class TestGuest {
  readonly port: number;
  readonly address: string;
  /** What this browser sends with every request, as its page does. */
  key = secretOf();
  readonly #open: IncomingMessage[] = [];

  constructor(port: number, address = nextAddress()) {
    this.port = port;
    this.address = address;
  }

  get origin(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async send(
    method: string,
    path: string,
    { headers = {}, body }: { headers?: OutgoingHttpHeaders; body?: string | undefined } = {},
  ): Promise<IncomingMessage> {
    const asked = request({
      host: "127.0.0.1",
      port: this.port,
      localAddress: this.address,
      method,
      path,
      headers,
      agent: false,
    });
    asked.end(body);
    const [response] = (await once(asked, "response")) as [IncomingMessage];
    response.on("error", () => {});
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
      ...headers,
    };
    const response = await this.send("POST", path, {
      headers: Object.fromEntries(Object.entries(all).filter(([, value]) => value !== undefined)),
      body:
        typeof body === "string" ? body : JSON.stringify({ key: this.key, ...(body as object) }),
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
      },
      body: JSON.stringify({ id, key: this.key, ...more }),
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
export async function rawGuest(
  port: number,
  localAddress = nextAddress(),
): Promise<{ socket: Socket; heard: () => string }> {
  const socket = connect({ port, host: "127.0.0.1", localAddress });
  let heard = "";
  socket.setEncoding("latin1").on("data", (chunk: string) => (heard += chunk));
  socket.on("error", () => {});
  await once(socket, "connect");
  return { socket, heard: () => heard };
}

/** Waits until a connection is closed, also when it was cut. */
export const closed = (socket: Socket) =>
  socket.closed ? Promise.resolve() : new Promise<void>((resolve) => socket.on("close", resolve));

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
