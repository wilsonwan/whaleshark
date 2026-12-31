import { socketPathFor } from "../apps/server/src/paths.ts";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  connectProtocolClient,
  startProcess,
  withTimeout,
  type ProtocolClient,
  type ServerProcess,
} from "../apps/server/src/test-support.ts";
import type { KnownEvent, TimelineItem } from "../packages/protocol/src/index.ts";

export const waitMs = 60_000;

export type EndWork = () => unknown;

export async function timed<T>(work: () => Promise<T>): Promise<{ ms: number; value: T }> {
  const start = performance.now();
  const value = await work();
  return { ms: performance.now() - start, value };
}

export interface Computer {
  home: string;
  dataDir: string;
}

export function makeComputer(root: string, name: string): Computer {
  const home = join(root, `${name}-home`);
  mkdirSync(join(home, ".ssh"), { recursive: true, mode: 0o700 });
  return { home, dataDir: join(root, name) };
}

export async function startServer(
  checkout: string,
  setup: string,
  { home, dataDir }: Computer,
  env: NodeJS.ProcessEnv = {},
  entryPath = "apps/server/src/test-entry.ts",
): Promise<ServerProcess> {
  const entry = join(checkout, entryPath);
  const server = startProcess(["--disable-sigusr1", entry, setup, "run", "--data-dir", dataDir], {
    env: { HOME: home, WHALESHARK_FAKE_PACED: "0", WHALESHARK_TERMINAL_HOST: "detached", ...env },
  });
  await server.waitForLog(/^Listening on /m, waitMs);
  return server;
}

export async function stopServer(server: ServerProcess): Promise<void> {
  server.child.kill("SIGTERM");
  await withTimeout(server.exited, waitMs, "the server to stop");
}

export const connectTo = ({ dataDir }: Computer) => connectProtocolClient(socketPathFor(dataDir));

/** Waits for the first event after `from` that `match` accepts, and reads each event only once. */
export function eventAfter(
  client: ProtocolClient,
  from: number,
  match: (event: KnownEvent) => boolean,
  what: string,
): Promise<true> {
  let read = from;
  return client.waitForChange(
    () => {
      while (read < client.events.length) if (match(client.events[read++]!)) return true;
      return undefined;
    },
    waitMs,
    () => `Timed out waiting for ${what}`,
  );
}

export const isAnswer = (session: string) => (event: KnownEvent) =>
  event.name === "timeline.changed" &&
  event.data.session === session &&
  event.data.items.some(({ kind }) => kind !== "user");

export function endOfTurn(session: string) {
  let hasBegun = false;
  return (event: KnownEvent) => {
    if (event.name !== "directory.changed") return false;
    for (const entity of event.data.entities) {
      if (entity.kind !== "session" || entity.id !== session) continue;
      if (entity.data.state === "working") hasBegun = true;
      else if (hasBegun) return true;
    }
    return false;
  };
}

/** The items of a session, oldest first, read a page at a time from its end. */
export async function readWholeSession(
  { client }: ProtocolClient,
  session: string,
): Promise<TimelineItem[]> {
  const pages: TimelineItem[][] = [];
  let before: number | undefined;
  for (;;) {
    const page = await client.call("timeline.fetch", {
      session,
      ...(before !== undefined && { before }),
    });
    pages.unshift(page.items);
    if (!page.older) return pages.flat();
    before = page.items[0]!.seq;
  }
}
