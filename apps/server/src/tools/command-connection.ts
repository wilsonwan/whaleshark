import { randomUUID } from "node:crypto";
import type { Writable } from "node:stream";
import { parseExactly } from "../hub/exact-json.ts";
import { ProgramRefusal } from "../program.ts";
import type { SessionClock } from "../timeline.ts";
import {
  type CatalogueKey,
  type CommandCatalogues,
  type ToolPages,
  negotiation,
  ToolDiscovery,
} from "./command-catalogue.ts";
import { maxMessages, startMs, type LinkBuffers, type StdioTransport } from "./relay-buffers.ts";
import { validResult, type Id, type Message } from "./relay-message.ts";

const idleMs = 10 * 60_000;
const listFailure = "The MCP server could not list its tools.";

export interface CommandLaunch {
  signal: AbortSignal;
  since: number;
  initialize: string;
  cached?: (key: CatalogueKey) => boolean;
  attach: (key: CatalogueKey, input: Writable) => void;
  output: (chunk: Buffer) => void;
  ended: (reason?: string) => void;
}

export interface LocalCommand {
  every: boolean;
  credentials: string[];
  catalogues: CommandCatalogues;
  launch: (start: CommandLaunch) => Promise<void>;
}

interface Link {
  clock: SessionClock;
  name: string;
  buffers: LinkBuffers;
  stdio: StdioTransport;
  pending: () => boolean;
  read: (chunk: Buffer) => void;
  answer: (text: string) => void;
  reset: () => void;
  refused: (reason: string) => void;
  close: (reason?: string) => void;
}

interface Waiting {
  text: string;
  id?: Id;
  hash?: string;
  list: boolean;
  release: () => void;
}

interface Discovery {
  id: string;
  tools: ToolDiscovery;
  waiting: Map<string, Id>;
  timer: unknown;
}

const response = (id: Id, result: string) =>
  '{"jsonrpc":"2.0","id":' + JSON.stringify(id) + ',"result":' + result + "}";

export class CommandConnection {
  readonly #command: LocalCommand;
  readonly #link: Link;
  readonly #cursor = randomUUID();
  #process?: AbortController;
  #key?: CatalogueKey;
  #sessionSpecificTools = false;
  #initialize = "";
  #initialId?: Id;
  #initialized = "";
  #negotiation?: string;
  #version?: string;
  #discovery?: Discovery;
  readonly #obsoleteLists = new Set<Id>();
  #starting?: { id: string; timer: unknown };
  #queue: Waiting[] = [];
  #active = false;
  #idle?: unknown;

  constructor(command: LocalCommand, link: Link) {
    this.#command = command;
    this.#link = link;
  }

  write(text: string, message: Message, hash: string | undefined, elapsed: number) {
    const { stdio, buffers } = this.#link;
    if (message.kind === "request" && message.method === "initialize") {
      if (!this.#command.every && !buffers.retainHandshake(Buffer.byteLength(text))) return false;
      this.#initialize = text;
      this.#initialId = message.id;
      this.#start(elapsed);
      return true;
    }
    if (message.kind === "notification" && message.method === "notifications/initialized") {
      if (!this.#command.every) {
        if (!buffers.retainHandshake(Buffer.byteLength(text))) return false;
        this.#initialized = text;
      }
      if (!this.#process) return true;
      if (!stdio.write(text)) return false;
      if (this.#command.every) return true;
      if (!this.#negotiation) this.#stop();
      else this.#discover();
      return true;
    }
    const list = message.kind === "request" && message.method === "tools/list";
    if (list && !this.#command.every && this.#listing(text, message.id, hash!)) return true;
    if (!this.#command.every && message.kind === "request" && message.method === "ping") {
      this.#link.answer(response(message.id, "{}"));
      return true;
    }
    if (this.#process && !this.#starting) {
      if (message.kind !== "response") this.#active = true;
      this.#clearIdle();
      const written = stdio.write(text, hash);
      this.settled();
      return written;
    }
    const release = buffers.hold(Buffer.byteLength(text) + 1);
    if (!release) return false;
    this.#queue.push({
      text,
      id: message.kind === "request" ? message.id : undefined,
      hash,
      release,
      list,
    });
    if (!this.#starting) this.#start(elapsed);
    return true;
  }

  get #catalogueKey() {
    const key = this.#key!;
    return this.#sessionSpecificTools ? { ...key, context: key.context + ":" + this.#cursor } : key;
  }

  #listing(text: string, id: Id, hash: string) {
    const { params } = JSON.parse(text) as { params?: { cursor?: string } };
    const cursor = params?.cursor;
    if (this.#discovery && cursor === undefined) {
      this.#discovery.waiting.set(hash, id);
      return true;
    }
    if (this.#process && !this.#starting && !cursor?.startsWith(this.#cursor)) return false;
    const cached = this.#command.catalogues.get(this.#catalogueKey);
    if (cursor === undefined) {
      if (!cached) return false;
      this.#page(id, cached, 0);
      return true;
    }
    const page = Number(cursor.slice(cursor.lastIndexOf("-") + 1));
    if (cached && page > 0 && cursor === this.#token(cached, page) && cached.pages[page])
      this.#page(id, cached, page);
    else this.#error(id, "The MCP tool list cursor is no longer valid.");
    return true;
  }

  discard(hash: string) {
    if (this.#discovery?.waiting.delete(hash)) return true;
    const at = this.#queue.findIndex((item) => item.hash === hash);
    if (at < 0) return this.#link.stdio.discard(hash);
    this.#queue.splice(at, 1)[0]!.release();
    if (!this.#queue.length) this.#stop();
    return true;
  }

  #start(elapsed: number) {
    const { clock, name, refused, stdio, read } = this.#link;
    const { every, launch } = this.#command;
    this.#process = new AbortController();
    const { signal } = this.#process;
    const since = clock.now() - elapsed;
    const initial = !this.#initialized;
    if (!initial) {
      this.#starting = {
        id: randomUUID(),
        timer: clock.setTimeout(
          () => {
            refused("30 second start");
            this.#failed("The MCP server " + name + " did not start within 30 seconds.");
          },
          Math.max(0, startMs - elapsed),
        ),
      };
    }
    const ended = (reason?: string) => {
      if (!signal.aborted) this.#failed(reason);
    };
    void launch({
      signal,
      since,
      initialize: this.#initialize,
      cached: initial && !every ? (key) => this.#cached(key) : undefined,
      attach: (key, input) => {
        this.#key = key;
        stdio.attach(input, () => true);
        const request = this.#starting
          ? JSON.stringify({ ...(parseExactly(this.#initialize) as object), id: this.#starting.id })
          : this.#initialize;
        stdio.write(request);
        if (every) this.#initialize = "";
      },
      output: (chunk) => {
        if (!signal.aborted) read(chunk);
      },
      ended,
    }).catch((error: unknown) =>
      ended(
        error instanceof ProgramRefusal
          ? error.message
          : "The MCP server " + name + " could not be started.",
      ),
    );
  }

  #cached(key: CatalogueKey) {
    const entry = this.#command.catalogues.get(key, this.#link.clock.now());
    if (!entry) return false;
    this.#key = key;
    this.#version = (JSON.parse(entry.initialize) as { protocolVersion: string }).protocolVersion;
    this.#stop();
    this.#link.answer(response(this.#initialId!, entry.initialize));
    return true;
  }

  receive(message: Message, text: string) {
    if (!this.#process) return true;
    if (this.#starting) {
      this.#handshake(message, text);
      return true;
    }
    const listing = this.#discovery;
    if (listing && message.kind === "request" && message.method !== "ping")
      this.#sessionSpecificTools = true;
    if (message.kind === "notification" && message.method === "notifications/tools/list_changed")
      this.#toolsChanged();
    if (message.kind !== "response") return false;
    if (this.#obsoleteLists.delete(message.id)) return true;
    if (!this.#initialized && message.id === this.#initialId && message.result) {
      this.#version = String(message.result.protocolVersion);
      const capabilities = message.result.capabilities as { tools?: unknown } | undefined;
      if (!this.#command.every && capabilities?.tools) this.#negotiation = negotiation(text);
      return false;
    }
    if (!listing || message.id !== listing.id) return false;
    const { result } = message;
    if (
      !result ||
      !validResult("tools/list", result) ||
      !listing.tools.append(text, this.#link.buffers)
    ) {
      this.#endDiscovery(false);
    } else if (typeof result.nextCursor === "string") {
      listing.id = randomUUID();
      this.#list(listing.id, result.nextCursor);
    } else {
      this.#endDiscovery(true);
    }
    return true;
  }

  #handshake(message: Message, text: string) {
    const { stdio, clock } = this.#link;
    if (message.kind === "request" && message.method === "ping") {
      stdio.write(response(message.id, "{}"));
      return;
    }
    if (message.kind === "notification" && message.method === "notifications/message") return;
    if (
      message.kind !== "response" ||
      message.id !== this.#starting!.id ||
      !message.result ||
      !validResult("initialize", message.result) ||
      message.result.protocolVersion !== this.#version
    )
      return this.#failed();
    clock.clearTimeout(this.#starting!.timer);
    this.#starting = undefined;
    if (!stdio.write(this.#initialized)) return;
    const capabilities = message.result.capabilities as { tools?: unknown };
    if (capabilities.tools && this.#queue.some((item) => item.list)) {
      this.#negotiation = negotiation(text);
      this.#discover();
    }
    for (const item of this.#queue.splice(0)) {
      item.release();
      if (item.list && this.#discovery) this.#discovery.waiting.set(item.hash!, item.id!);
      else {
        this.#active = true;
        if (!stdio.write(item.text, item.hash)) break;
      }
    }
    this.settled();
  }

  #discover() {
    const id = randomUUID();
    this.#discovery = {
      id,
      tools: new ToolDiscovery(),
      waiting: new Map(),
      timer: this.#link.clock.setTimeout(() => {
        this.#obsoleteLists.add(this.#discovery!.id);
        this.#endDiscovery(false);
      }, startMs),
    };
    this.#list(id);
  }

  #toolsChanged() {
    this.#key = this.#command.catalogues.toolsChanged(this.#key!);
    const listing = this.#discovery;
    if (!listing) return;
    this.#obsoleteLists.add(listing.id);
    if (this.#obsoleteLists.size >= maxMessages) return this.#endDiscovery(false);
    listing.tools.release();
    listing.tools = new ToolDiscovery();
    listing.id = randomUUID();
    this.#list(listing.id);
  }

  #list(id: string, cursor?: string) {
    this.#link.stdio.write(
      JSON.stringify({ jsonrpc: "2.0", id, method: "tools/list", params: { cursor } }),
    );
  }

  #endDiscovery(complete: boolean) {
    if (!this.#discovery) return;
    const { tools, waiting, timer } = this.#discovery;
    this.#link.clock.clearTimeout(timer);
    this.#discovery = undefined;
    tools.release();
    const entry =
      complete && this.#negotiation
        ? this.#command.catalogues.save(
            this.#catalogueKey,
            this.#link.clock.now(),
            this.#negotiation,
            tools.pages,
          )
        : undefined;
    this.#negotiation = undefined;
    for (const id of waiting.values()) {
      if (entry) this.#page(id, entry, 0);
      else this.#error(id, listFailure);
    }
    this.settled();
  }

  #token(list: ToolPages, index: number) {
    return this.#cursor + "-" + list.generation + "-" + index;
  }

  #page(id: Id, list: ToolPages, index: number) {
    const { pages } = list;
    const next =
      index + 1 < pages.length ? ',"nextCursor":"' + this.#token(list, index + 1) + '"' : "";
    this.#link.answer(response(id, '{"tools":' + pages[index]! + next + "}"));
  }

  #error(id: Id, message: string) {
    this.#link.answer(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message } }));
  }

  #failed(reason?: string) {
    if (!this.#starting) return this.#link.close(reason);
    this.#stop();
    for (const item of this.#queue.splice(0)) {
      item.release();
      if (item.id !== undefined)
        this.#error(
          item.id,
          reason ?? "The MCP server " + this.#link.name + " could not be started.",
        );
    }
  }

  settled() {
    if (
      !this.#process ||
      !this.#initialized ||
      this.#command.every ||
      this.#starting ||
      this.#discovery ||
      this.#idle !== undefined
    )
      return;
    const { clock, pending } = this.#link;
    if (pending()) return;
    if (!this.#active) {
      const current = this.#process;
      queueMicrotask(() => {
        if (current === this.#process && !this.#active && !pending()) this.#stop();
      });
      return;
    }
    this.#idle = clock.setTimeout(() => {
      this.#idle = undefined;
      if (!pending()) this.#stop();
    }, idleMs);
  }

  #clearIdle() {
    if (this.#idle === undefined) return;
    this.#link.clock.clearTimeout(this.#idle);
    this.#idle = undefined;
  }

  #stop() {
    this.#process?.abort();
    this.#process = undefined;
    this.#link.stdio.close();
    this.#link.reset();
    this.#active = false;
    this.#obsoleteLists.clear();
    this.#clearIdle();
    if (this.#starting) this.#link.clock.clearTimeout(this.#starting.timer);
    this.#starting = undefined;
  }

  close() {
    if (this.#discovery) this.#link.clock.clearTimeout(this.#discovery.timer);
    this.#discovery = undefined;
    this.#stop();
    for (const item of this.#queue.splice(0)) item.release();
  }
}
