import { createHash, randomBytes } from "node:crypto";
import { createServer, get, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { SessionClock } from "../timeline.ts";
import type { DownloadReply, DownloadSource } from "./download-source.ts";
import { modelFileUrl, type HubFile, type ModelFile } from "./models.ts";

export class TestClock implements SessionClock {
  time = 0;
  delays: number[] = [];
  #timers = new Map<number, { at: number; callback: () => void }>();
  #nextId = 1;

  now(): number {
    return this.time;
  }

  setTimeout(callback: () => void, ms: number): unknown {
    const id = this.#nextId++;
    this.delays.push(ms);
    this.#timers.set(id, { at: this.time + ms, callback });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.#timers.delete(handle as number);
  }

  advance(ms: number): void {
    this.time += ms;
    for (const [id, timer] of this.#timers) {
      if (timer.at <= this.time) {
        this.#timers.delete(id);
        timer.callback();
      }
    }
  }

  get pending(): number {
    return this.#timers.size;
  }
}

export function testFile(name: string, content: Buffer): HubFile {
  return {
    repository: `test/${name}`,
    file: `${name}.gguf`,
    revision: "a".repeat(40),
    bytes: content.length,
    sha256: createHash("sha256").update(content).digest("hex"),
  };
}

export function randomContent(bytes: number): Buffer {
  return randomBytes(bytes);
}

export function filePath(file: ModelFile): string {
  return new URL(modelFileUrl(file)).pathname;
}

export interface ServeOptions {
  /** Answers 200 with the whole content whatever the request asks. */
  ignoreRange?: boolean;
  /** Ends the body after this many bytes. The reply gives no length. */
  endAfter?: number;
  /** Sends this many bytes of the body and then destroys the connection. */
  destroyAfter?: number;
  /** Sends this many bytes of the body and then sends nothing more, keeping the connection open. The reply gives no length. */
  holdAfter?: number;
}

function write(response: ServerResponse, chunk: Buffer): Promise<void> {
  return new Promise((resolve) => response.write(chunk, () => resolve()));
}

export async function serveContent(
  content: Buffer,
  request: IncomingMessage,
  response: ServerResponse,
  options: ServeOptions = {},
): Promise<void> {
  const match = options.ignoreRange ? null : /^bytes=(\d+)-$/.exec(request.headers.range ?? "");
  const start = match === null ? 0 : Number(match[1]);
  const body = content.subarray(start);
  const limit = options.endAfter ?? options.destroyAfter ?? options.holdAfter ?? body.length;
  response.writeHead(match === null ? 200 : 206, {
    ...(options.endAfter === undefined && options.holdAfter === undefined
      ? { "Content-Length": body.length }
      : {}),
    ...(match === null
      ? {}
      : { "Content-Range": `bytes ${start}-${content.length - 1}/${content.length}` }),
  });
  for (let at = 0; at < Math.min(limit, body.length); at += 16 * 1024) {
    await write(response, body.subarray(at, Math.min(at + 16 * 1024, limit, body.length)));
  }
  if (options.destroyAfter !== undefined) response.destroy();
  else if (options.holdAfter === undefined) response.end();
}

export type Route = (request: IncomingMessage, response: ServerResponse) => void | Promise<void>;

export interface LocalServer {
  requests: { path: string; range: string | undefined }[];
  urls: string[];
  route(path: string, handler: Route): void;
  /** Sends any `https:` address to this server, whatever its host. */
  source: DownloadSource;
  close(): Promise<void>;
}

export async function startLocalServer(): Promise<LocalServer> {
  const routes = new Map<string, Route>();
  const requests: LocalServer["requests"] = [];
  const urls: string[] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    requests.push({ path, range: request.headers.range });
    const route = routes.get(path);
    if (route === undefined) {
      response.writeHead(404).end();
      return;
    }
    void Promise.resolve(route(request, response)).catch(() => response.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const source: DownloadSource = {
    get(url, headers, signal) {
      urls.push(url.href);
      return new Promise<DownloadReply>((resolve, reject) => {
        if (url.protocol !== "https:") {
          reject(new Error(`A request for ${url.href}`));
          return;
        }
        const request = get(
          { host: "127.0.0.1", port, path: url.pathname + url.search, headers, signal },
          (response) =>
            resolve({
              status: response.statusCode ?? 0,
              location: response.headers.location,
              contentRange: response.headers["content-range"],
              body: response,
            }),
        );
        request.on("error", reject);
      });
    },
  };
  return {
    requests,
    urls,
    route: (path, handler) => routes.set(path, handler),
    source,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/**
 * A source that answers every request with the content in chunks of `chunkBytes`, calling
 * `afterChunk` once each chunk has been taken. It stops when the signal aborts.
 */
export function chunkedSource(
  content: Buffer,
  chunkBytes: number,
  afterChunk: (index: number) => void | Promise<void>,
): DownloadSource {
  return {
    async get(_url, _headers, signal) {
      async function* body() {
        for (let at = 0, index = 0; at < content.length; at += chunkBytes, index++) {
          signal.throwIfAborted();
          yield content.subarray(at, at + chunkBytes);
          await afterChunk(index);
        }
      }
      return { status: 200, location: undefined, contentRange: undefined, body: body() };
    },
  };
}
