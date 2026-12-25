import { maxFaviconBytes, type Result } from "@whaleshark/protocol";
import { get } from "node:https";
import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";
import { destination } from "./mcp/http.ts";
import { iconImage } from "./project-icon-image.ts";
import { pageIcons } from "./project-icon-search.ts";

type Answer = Result<"images.favicon">;
const missing: Answer = { icon: null };

async function request(url: URL, signal: AbortSignal) {
  const options = await destination(url, undefined);
  signal.throwIfAborted();
  return new Promise<IncomingMessage>((resolve, reject) => {
    get({ ...options, headers: { Host: url.hostname }, signal }, resolve).on("error", reject);
  });
}

function siteLink(base: URL, href: string) {
  const url = URL.parse(href, base);
  return url &&
    url.origin === base.origin &&
    !url.username &&
    !url.password &&
    url.protocol === "https:"
    ? url
    : null;
}

async function read(url: URL, signal: AbortSignal, send: typeof request, html = false) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await send(url, signal);
    try {
      if ([301, 302, 303, 307, 308].includes(response.statusCode ?? 0)) {
        const next = response.headers.location && siteLink(url, response.headers.location);
        if (!next) return;
        url = next;
        continue;
      }
      if (response.statusCode !== 200) return;
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of response) {
        if (!Buffer.isBuffer(chunk)) return;
        const bytes = chunk;
        if (size + bytes.length > maxFaviconBytes) {
          if (!html) return;
          chunks.push(bytes.subarray(0, maxFaviconBytes - size));
          break;
        }
        chunks.push(bytes);
        size += bytes.length;
      }
      return { url, bytes: Buffer.concat(chunks) };
    } finally {
      response.destroy();
    }
  }
}

async function iconAt(
  url: URL,
  signal: AbortSignal,
  send: typeof request,
): Promise<Answer | undefined> {
  const response = await read(url, signal, send);
  if (!response) return;
  const { bytes } = response;
  const image = iconImage(bytes);
  if (!image?.size || image.type === "image/svg+xml") return;
  const { width, height } = image.size;
  if (!width || !height || width > 512 || height > 512) return;
  return { icon: { type: image.type, data: bytes.toString("base64") } };
}

async function find(host: string, signal: AbortSignal, send: typeof request): Promise<Answer> {
  const root = new URL(`https://${host}/`);
  const standard = await iconAt(new URL("/favicon.ico", root), signal, send);
  if (standard) return standard;
  const page = await read(root, signal, send, true);
  if (page)
    for (const { manifest, href } of pageIcons(page.bytes.toString())) {
      if (manifest) continue;
      const url = siteLink(page.url, href);
      if (!url || /\.svg$/i.test(url.pathname) || url.pathname === "/favicon.ico") continue;
      return (await iconAt(url, signal, send)) ?? missing;
    }
  return missing;
}

export class Favicons {
  readonly #cache = new Map<string, { expires: number; answer: Promise<Answer> }>();
  readonly #send: typeof request;
  #running = 0;
  #starts: number[] = [];
  constructor(send = request) {
    this.#send = send;
  }
  async read(host: string): Promise<Answer> {
    if (
      !/^(?:[a-z0-9-]{1,63}\.)+[a-z]{2,63}$/.test(host) ||
      isIP(host) ||
      /\.(localhost|local|internal|home|lan|onion)$/.test(host)
    )
      return missing;
    const now = Date.now();
    const cached = this.#cache.get(host);
    if (cached && cached.expires > now) return cached.answer;
    this.#starts = this.#starts.filter((start) => now - start < 60000);
    if (this.#running >= 6 || this.#starts.length >= 60) return missing;
    this.#starts.push(now);
    this.#running++;
    const signal = AbortSignal.timeout(5000);
    const answer = Promise.race([
      find(host, signal, this.#send),
      new Promise<Answer>((resolve) =>
        signal.addEventListener("abort", () => resolve(missing), { once: true }),
      ),
    ])
      .catch(() => missing)
      .finally(() => {
        this.#running--;
      });
    this.#cache.delete(host);
    if (this.#cache.size >= 128) this.#cache.delete(this.#cache.keys().next().value!);
    this.#cache.set(host, { expires: now + 3600000, answer });
    return answer;
  }
}
