import type { EventData, EventName, Message } from "@whaleshark/protocol";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, vi } from "vite-plus/test";
import { openCloudKeys } from "../cloud-keys.ts";
import type { Handlers } from "../methods.ts";
import { memoryDatabase, setupConnection, setupHandlers } from "../test-connection.ts";
import type { Dictation } from "./dictation.ts";
import { TestClock } from "../test-sessions.ts";
import type { FakeScript } from "./fake-backend.ts";
import { SavedSettings } from "../saved-settings/index.ts";
import { createDictationHandlers } from "./handlers.ts";
import { placeTestModels, testDictation } from "./test-dictation.ts";

const folders: string[] = [];
const dictations: Dictation[] = [];

export function speech(ms: number): Int16Array {
  return Int16Array.from({ length: ms * 16 }, (_, index) =>
    Math.floor((index * 880) / 16_000) % 2 === 0 ? 8000 : -8000,
  );
}

export function silence(ms: number): Int16Array {
  return new Int16Array(ms * 16);
}

export function join16(...parts: Int16Array[]): Int16Array {
  const all = new Int16Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

export function base64(samples: Int16Array): string {
  return Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).toString("base64");
}

export function until(check: () => void): Promise<void> {
  return vi.waitFor(check, { timeout: 60_000, interval: 5 });
}

export function removeFolders(): void {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
}

export async function closeDictations(): Promise<void> {
  await Promise.all(dictations.splice(0).map((dictation) => dictation.close()));
  removeFolders();
}

export function temporaryFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "ws-dictate-"));
  folders.push(folder);
  return folder;
}

export interface SetupOptions {
  /** One script for the engine, or one for each engine process started, the last one again. */
  scripts?: FakeScript[];
  files?: boolean;
  model?: string;
  device?: "auto" | "gpu" | "cpu";
  /** Left out of `closeDictations`, for a world that several tests share; `close` ends it. */
  kept?: boolean;
}

export type Client = ReturnType<typeof connect>;

export function setup(options: SetupOptions = {}) {
  const dataDir = options.kept ? mkdtempSync(join(tmpdir(), "ws-dictate-")) : temporaryFolder();
  if (options.files !== false) placeTestModels(dataDir);
  const scripts = options.scripts ?? [{ name: "echo" }];
  let starts = 0;
  const clock = new TestClock();
  clock.time = 0;
  const logs: string[] = [];
  const stops: (() => Promise<void>)[] = [];
  const db = memoryDatabase();
  const keys = openCloudKeys(dataDir, (line) => logs.push(line));
  const made = createDictationHandlers(
    {
      db,
      dataDir,
      saved: new SavedSettings(db, () => clock.now()),
      keys: keys.dictation,
      log: (line) => logs.push(line),
      onStop: (close) => stops.push(close),
    },
    testDictation(() => scripts[Math.min(starts++, scripts.length - 1)] as FakeScript, clock),
  );
  if (!options.kept) dictations.push(made.dictation);
  if (options.model !== undefined || options.device !== undefined) {
    made.dictation.configure({
      ...(options.model === undefined ? {} : { model: options.model }),
      ...(options.device === undefined ? {} : { device: options.device }),
    });
  }
  const handlers: Handlers = { ...setupHandlers({ db, dataDir }), ...made.handlers };
  return {
    ...made,
    keys,
    db,
    dataDir,
    clock,
    logs,
    stops,
    handlers,
    connect: (features: string[] = []) => connect(handlers, features),
    close: async () => {
      await made.dictation.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
    pids: () =>
      logs.flatMap((line) => {
        const match = /^Started the speech engine process (\d+)$/.exec(line);
        return match ? [Number(match[1])] : [];
      }),
  };
}

export function connect(handlers: Handlers, features: string[] = []) {
  const connection = setupConnection({ handlers });
  connection.hello(features);
  let nextId = 1;
  const call = (method: string, params: unknown = {}) => {
    const id = nextId++;
    connection.request(id, method, params);
    const reply = connection.sent.find(
      (message): message is Extract<Message, { type: "reply" }> =>
        message.type === "reply" && message.id === id,
    );
    if (reply === undefined) throw new Error(`${method} has no reply`);
    return reply;
  };
  const events = <N extends EventName>(name: N): EventData<N>[] =>
    connection.sent.flatMap((message) =>
      message.type === "event" && message.name === name ? [message.data as EventData<N>] : [],
    );
  return { ...connection, call, events };
}

export function begin(client: Client, project?: string, agent?: string, more: object = {}) {
  const reply = client.call("dictation.begin", { project, agent, ...more });
  if (reply.result === undefined) throw new Error(`begin failed: ${JSON.stringify(reply.error)}`);
  const result = reply.result as { dictation: string; model: string; liveText: boolean };
  const id = result.dictation;
  let seq = 0;
  const dictation = {
    id,
    result,
    send(samples: Int16Array, chunk = 3200) {
      for (let from = 0; from < samples.length; from += chunk) {
        const reply = client.call("dictation.audio", {
          dictation: id,
          seq: seq++,
          pcm: base64(samples.subarray(from, from + chunk)),
        });
        if (reply.error) throw new Error(`audio failed: ${JSON.stringify(reply.error)}`);
      }
    },
    finish: () => client.call("dictation.finish", { dictation: id }),
    cancel: () => client.call("dictation.cancel", { dictation: id }),
    texts: () => client.events("dictation.text").filter((text) => text.dictation === id),
    revisions: () => client.events("dictation.revised").filter((text) => text.dictation === id),
    previews: () => client.events("dictation.preview").filter((text) => text.dictation === id),
    ended: () => client.events("dictation.ended").filter((ended) => ended.dictation === id),
    pieces: () => dictation.texts().map((text) => text.text),
    async untilEnded() {
      await until(() => expect(dictation.ended()).toHaveLength(1));
      return dictation.ended()[0] as EventData<"dictation.ended">;
    },
  };
  return dictation;
}
