import { maxItemBytes } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import {
  addProject,
  connect,
  home,
  pingDuringLoad,
  socketPath,
  start,
  startSession,
  states,
  useSessionServers,
} from "./test-session-server.ts";
import { smallOutputLimits } from "./test-setups.ts";
import {
  connectProtocolClient,
  withTimeout,
  type ProtocolClient,
  type ServerProcess,
} from "./test-support.ts";

vi.setConfig({ testTimeout: 120_000 });
useSessionServers();

async function stalledClient(sessions: readonly string[]): Promise<ProtocolClient> {
  const client = await connectProtocolClient(socketPath);
  for (const session of sessions) await client.client.call("timeline.subscribe", { session });
  client.socket.pause();
  return client;
}

async function floodUntil(
  reader: ProtocolClient,
  sessions: readonly string[],
  done: () => boolean,
): Promise<void> {
  const ping = await pingDuringLoad(await connect(), home, 128 * 1024 * 1024);
  const turns = new Map<string, number>();
  while (!done()) {
    for (const session of sessions) {
      const from = turns.get(session);
      if (from !== undefined) {
        const seen = states(reader, session, from);
        if (!seen.includes("working") || seen.at(-1) === "working") continue;
      }
      turns.set(session, reader.events.length);
      await reader.client.call("sessions.send", { session, text: "flood" });
      await ping();
    }
    await ping();
  }
  expect(await ping()).toBeGreaterThan(0);
}

function closedLines(server: ServerProcess): string[] {
  return server
    .stderr()
    .split("\n")
    .filter((line) => line.startsWith("Closed a connection"));
}

const largestEvent = maxItemBytes + 64 * 1024;

describe("a client that does not read", () => {
  test("during flood it is closed once its unsent output passes its limit, with one log line, while a reading client is served and the turn ends done", async () => {
    const server = await start("flood-small-output");
    const reader = await connect();
    const session = await startSession(reader);
    const stalled = await stalledClient([session]);
    await floodUntil(reader, [session], () => closedLines(server).length > 0);
    const lines = closedLines(server);
    expect(lines).toEqual([
      expect.stringMatching(
        /^Closed a connection: its unsent output of \d+ bytes passed 2 MiB; the client is "test-client" version "1\.0\.0" on protocol 1$/,
      ),
    ]);
    const unsent = Number(/output of (\d+) bytes/.exec(lines[0] ?? "")?.[1]);
    expect(unsent).toBeGreaterThan(smallOutputLimits.connection);
    expect(unsent).toBeLessThanOrEqual(smallOutputLimits.connection + largestEvent);
    stalled.socket.resume();
    await withTimeout(stalled.client.ended, 10_000, "the stalled connection to end");
    await reader.waitForChange(
      () => (states(reader, session).at(-1) !== "working" ? true : undefined),
      60_000,
    );
    expect(states(reader, session).at(-1)).toBe("done");
    expect(await reader.client.call("ping")).toEqual({});
    expect(server.child.exitCode).toBeNull();
  });

  test("three stalled clients, each on its own session during flood: the one holding the most is cut each time the total passes its limit, and a reading client is served", async () => {
    const server = await start("flood-small-total-output");
    const reader = await connect();
    const project = await addProject(reader);
    const sessions: string[] = [];
    for (let n = 0; n < 3; n++) sessions.push(await startSession(reader, "fake", project));
    const stalled: ProtocolClient[] = [];
    for (const session of sessions) stalled.push(await stalledClient([session]));
    await floodUntil(reader, sessions, () => closedLines(server).length >= stalled.length);
    const lines = closedLines(server);
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      const match =
        /^Closed a connection: its unsent output of (\d+) bytes was the most, the next being (\d+) bytes, when the output held for all connections, (\d+) bytes, passed 4 MiB; the client is "test-client" version "1\.0\.0" on protocol 1$/.exec(
          line,
        );
      expect(match, line).not.toBeNull();
      const [held, next, total] = [Number(match?.[1]), Number(match?.[2]), Number(match?.[3])];
      expect(total).toBeGreaterThan(smallOutputLimits.total);
      expect(total).toBeLessThanOrEqual(smallOutputLimits.total + largestEvent);
      expect(held).toBeGreaterThanOrEqual(next);
    }
    for (const client of stalled) {
      client.socket.resume();
      await withTimeout(client.client.ended, 10_000, "a stalled connection to end");
    }
    await Promise.all(sessions.map((session) => reader.client.call("sessions.stop", { session })));
    for (const session of sessions)
      await reader.waitForChange(
        () => (states(reader, session).at(-1) !== "working" ? true : undefined),
        60_000,
      );
    expect(await reader.client.call("ping")).toEqual({});
    expect(server.child.exitCode).toBeNull();
  });
});
