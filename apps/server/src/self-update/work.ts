import type { Socket } from "node:net";
import {
  connectLocalServer,
  localSystem,
  errorCode,
  type LocalSystem,
} from "../../../../packages/local-server/src/local-server.ts";
import {
  CallError,
  ClientConnection,
  losesWorkOnRestart,
  settingsEntityId,
  type Entity,
} from "@whaleshark/protocol";
import { serverApp } from "../app.ts";

export type Work =
  | {
      kind: "idle" | "busy";
      version: string;
      updateByItself: boolean | undefined;
      /** An agent is in the middle of a step. */
      midStep?: boolean;
    }
  /** No server runs. */
  | { kind: "stopped" }
  /** A server runs and does not answer. */
  | { kind: "silent" }
  /** A server runs that this one cannot talk to. */
  | { kind: "incompatible" };

const answerMs = 10_000;

/** Asks the running server, of any version, whether something runs there that a restart ends. */
export class WorkWatch {
  #dataDir: string;
  #system: LocalSystem;
  #opening?: AbortController;
  #socket?: Socket;
  #client?: ClientConnection;
  #cursor?: { epoch: string; seq: number };
  #busy = new Set<string>();
  #updateByItself?: boolean;
  /** Some of what runs there could not be read, so nothing can be said about the rest. */
  #unreadable = false;

  constructor(dataDir: string, system = localSystem(process.platform)) {
    this.#system = system;
    this.#dataDir = dataDir;
  }

  close(): void {
    this.#opening?.abort();
    this.#client?.close();
    this.#socket?.destroy();
    this.#client = undefined;
    this.#socket = undefined;
    this.#cursor = undefined;
    this.#unreadable = false;
  }

  async look(): Promise<Work> {
    try {
      const client = this.#client ?? (await this.#connect());
      if (client === undefined) return { kind: "stopped" };
      const signal = AbortSignal.timeout(answerMs);
      const hello = await Promise.race([client.ready, aborted(signal)]);
      const cursor = this.#cursor;
      const { epoch, seq, reset, entities } = await client.call(
        "directory.subscribe",
        cursor ? { cursor } : {},
        { signal },
      );
      if (reset) this.#busy.clear();
      this.#read(entities);
      this.#cursor = { epoch, seq };
      if (this.#unreadable) return { kind: "incompatible" };
      const other = await otherActivity(client, signal);
      return {
        kind: other.busy || this.#busy.size > 0 ? "busy" : "idle",
        ...(other.midStep && { midStep: true }),
        version: hello.app.version,
        updateByItself: this.#updateByItself,
      };
    } catch (error) {
      this.close();
      const incompatible =
        error instanceof CallError &&
        error.failure.kind === "ended" &&
        error.failure.end.kind === "incompatible";
      return { kind: incompatible ? "incompatible" : "silent" };
    }
  }

  #read(entities: readonly Entity[]): void {
    for (const entity of entities) {
      if (entity.kind === "settings" && entity.id === settingsEntityId)
        this.#updateByItself = entity.data.updateByItself;
      if (entity.kind !== "session") continue;
      if (entity.data.archivedAt == null && losesWorkOnRestart(entity.data))
        this.#busy.add(entity.id);
      else this.#busy.delete(entity.id);
    }
  }

  async #connect(): Promise<ClientConnection | undefined> {
    const opening = new AbortController();
    this.#opening = opening;
    let socket: Socket;
    try {
      socket = await connectLocalServer(this.#dataDir, this.#system, {
        timeoutMs: answerMs,
        signal: opening.signal,
      });
    } catch (error) {
      if (["ENOENT", "ECONNREFUSED"].includes(errorCode(error))) return undefined;
      throw error;
    } finally {
      this.#opening = undefined;
    }
    socket.on("error", () => {});
    const client = new ClientConnection({
      app: { name: "whaleshark-update", version: serverApp.version },
      write: (bytes) => {
        if (!socket.destroyed) socket.write(bytes);
      },
      close: () => socket.destroy(),
      onUnreadableEntities: () => (this.#unreadable = true),
    });
    socket.on("data", (chunk: Buffer) => client.receive(chunk));
    socket.on("close", () => {
      client.streamClosed();
      if (this.#client === client) this.close();
    });
    this.#socket = socket;
    this.#client = client;
    client.open();
    return client;
  }
}

function aborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason as Error), { once: true });
  });
}

/** Older servers do not know, and then only the sessions count. */
async function otherActivity(client: ClientConnection, signal: AbortSignal) {
  try {
    return await client.call("server.activity", {}, { signal });
  } catch (error) {
    if (
      error instanceof CallError &&
      error.failure.kind === "error" &&
      error.failure.code === "unknown_method"
    )
      return { busy: false };
    throw error;
  }
}
