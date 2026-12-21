import type { ClientRequest, IncomingMessage } from "node:http";
import { Agent, request, type RequestOptions } from "node:https";

export class Unreadable extends Error {}
export class Missing extends Unreadable {}

const redirects = new Set([301, 302, 303, 307, 308]);
export const releases = "https://github.com/wilsonwan/whaleshark/releases";
export const tags = releases + "/tag/v";
/** The file in the `nightly-feed` pre-release that names the newest nightly. */
export const nightlyPointer = releases + "/download/nightly-feed/nightly.json";
const asset = /^https:\/\/release-assets\.githubusercontent\.com(?::443)?\/[!-~]*$/;
export type Connect = (url: string, options: RequestOptions) => ClientRequest;
export type Receive = (chunk: Buffer, received: number, total?: number) => Promise<void>;

function location(response: IncomingMessage, discovery: boolean) {
  const locations = response.headersDistinct.location;
  if (locations?.length !== 1) throw new Unreadable();
  const [target] = locations;
  if (discovery) {
    if (target.length > 256 || !target.startsWith(tags)) throw new Unreadable();
  } else if (target.length > 8192 || !asset.test(target) || /[#\\]/.test(target))
    throw new Unreadable();
  return target;
}

function lengthOf(response: IncomingMessage, limit: number) {
  const headers = response.headersDistinct;
  const length = headers["content-length"];
  const transfer = headers["transfer-encoding"];
  const encoding = headers["content-encoding"];
  if (
    headers["content-range"] ||
    (encoding && (encoding.length !== 1 || encoding[0].toLowerCase() !== "identity")) ||
    (transfer && (transfer.length !== 1 || transfer[0].toLowerCase() !== "chunked" || length))
  )
    throw new Unreadable();
  if (!length) return;
  if (
    length.length !== 1 ||
    !/^[0-9]+$/.test(length[0]) ||
    !Number(length[0]) ||
    Number(length[0]) > limit
  )
    throw new Unreadable();
  return Number(length[0]);
}

export async function timed<T>(
  signal: AbortSignal,
  ms: number,
  run: (signal: AbortSignal) => Promise<T>,
) {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), ms);
  const combined = AbortSignal.any([signal, timeout.signal]);
  try {
    combined.throwIfAborted();
    const result = await run(combined);
    combined.throwIfAborted();
    return result;
  } finally {
    clearTimeout(timer);
  }
}

export class Requests {
  private readonly connect: Connect;
  private readonly version: string;

  constructor(version: string, connect: Connect = request) {
    this.version = version;
    this.connect = connect;
  }

  private async hop(url: string, signal: AbortSignal, limit: number, receive?: Receive) {
    const timeout = new AbortController();
    const stop = AbortSignal.any([signal, timeout.signal]);
    stop.throwIfAborted();
    const agent = new Agent({ keepAlive: false, maxCachedSessions: 0, rejectUnauthorized: true });
    const req = this.connect(url, {
      agent,
      method: "GET",
      rejectUnauthorized: true,
      maxHeaderSize: 16384,
      headers: { "User-Agent": "Whaleshark/" + this.version, Connection: "close" },
      signal: stop,
    });
    req.maxHeadersCount = 0;
    let timer = setTimeout(() => timeout.abort(), 30000);
    let response: IncomingMessage | undefined;
    let failed = false;
    try {
      response = await new Promise<IncomingMessage>((resolve, reject) => {
        req.once("response", resolve);
        req.on("error", (error: NodeJS.ErrnoException) => {
          failed = true;
          reject(error.code?.startsWith("HPE_") ? new Unreadable() : error);
        });
        req.once("upgrade", (_response, socket) => {
          socket.destroy();
          reject(new Unreadable());
        });
        req.end();
      });
      const status = response.statusCode!;
      if (redirects.has(status)) return location(response, !receive);
      if (status === 404) throw new Missing();
      if (!receive || status !== 200) throw new Unreadable();
      const total = lengthOf(response, limit);
      let received = 0;
      const chunks: AsyncIterable<Buffer> = response;
      for await (const chunk of chunks) {
        stop.throwIfAborted();
        received += chunk.length;
        if (received > (total ?? limit)) throw new Unreadable();
        clearTimeout(timer);
        timer = setTimeout(() => timeout.abort(), 60000);
        await receive(chunk, received, total);
      }
      stop.throwIfAborted();
      if (failed || !response.complete || !received || (total !== undefined && total !== received))
        throw new Unreadable();
    } finally {
      clearTimeout(timer);
      response?.destroy();
      req.destroy();
      agent.destroy();
    }
  }

  async latest(signal: AbortSignal) {
    const target = await this.hop(releases + "/latest", signal, 0);
    if (!target) throw new Unreadable();
    return target.slice(tags.length);
  }

  /** Reads `url` itself: any redirect fails. */
  async page(url: string, signal: AbortSignal, limit: number, receive: Receive) {
    if (await this.hop(url, signal, limit, receive)) throw new Unreadable();
  }

  async file(url: string, signal: AbortSignal, limit: number, receive: Receive) {
    const visited = new Set<string>();
    for (;;) {
      if (visited.size > 5 || visited.has(url)) throw new Unreadable();
      visited.add(url);
      const next = await this.hop(url, signal, limit, receive);
      if (!next) return;
      url = next;
    }
  }
}
