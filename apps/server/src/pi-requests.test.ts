import { once } from "node:events";
import { mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { expect, test, vi } from "vite-plus/test";
import type { AdapterEvent, AgentAdapter } from "./adapter.ts";
import { claudeCodeAdapter } from "./claude-code.ts";
import { ConnectionPool } from "./connections.ts";
import { fakeDictation } from "./dictation/test-dictation.ts";
import { Directory } from "./directory.ts";
import { Machine } from "./machine.ts";
import { createHandlers } from "./methods.ts";
import { piAdapter } from "./pi.ts";
import type { OpenRequest } from "./requests.ts";
import type { Sessions } from "./sessions.ts";
import { memoryDatabase } from "./test-connection.ts";
import {
  connect,
  dataDir,
  home,
  socketPath,
  startSession,
  useSessionServers,
  waitForOpenRequests,
} from "./test-session-server.ts";
import { MemoryProcesses } from "./test-sessions.ts";
import { piStandIn, standIn, standInVersion } from "./test-setups.ts";

useSessionServers();

function liveRequests(sessions: Sessions, id: string) {
  const reads = vi.spyOn(Map.prototype, "get");
  try {
    sessions.check(id);
    const index = reads.mock.calls.findIndex(([key]) => key === id);
    const live = reads.mock.results[index]?.value as {
      turn: { requests: Map<string, OpenRequest> };
    };
    return live.turn.requests;
  } finally {
    reads.mockRestore();
  }
}

test.each([
  { agent: "pi", text: "ask", count: 4, kind: "question" },
  { agent: "claudecode", text: "question", count: 1, kind: "question" },
  { agent: "claudecode", text: "ask", count: 1, kind: "approval" },
])(
  "$agent $kind requests keep their answer restrictions across a client reconnect",
  async ({ agent, text, count, kind }) => {
    mkdirSync(dataDir, { mode: 0o700 });
    const db = memoryDatabase();
    const stop: (() => Promise<void>)[] = [];
    const events: AdapterEvent[] = [];
    const adapter =
      agent === "pi"
        ? piAdapter(() => piStandIn())
        : claudeCodeAdapter({ locate: () => standIn(standInVersion) });
    const observed: AgentAdapter = {
      ...adapter,
      tools: undefined,
      open(options) {
        return adapter.open({
          ...options,
          report(event) {
            if (event.type === "request") events.push(event);
            options.report(event);
          },
        });
      },
    };
    let sessions!: () => Sessions;
    const directory = new Directory();
    const handlers = createHandlers(
      {
        db,
        home,
        dataDir,
        uid: process.getuid!(),
        directory,
        log: () => {},
        fail: (error) => {
          throw error;
        },
        onStop: (close) => stop.push(close),
        processes: new MemoryProcesses(),
        machine: new Machine({ directory, readHostName: () => "test", log: () => {} }),
        tools: {
          containsToken: () => false,
          serve(options) {
            sessions = () => options.sessions() as Sessions;
            return {
              grant() {
                throw new Error("Unexpected grant");
              },
              turnEnded() {},
            };
          },
        },
      },
      {
        adapters: [observed],
        environment: async () => ({
          HOME: home,
          PATH: "/usr/bin:/bin",
          WHALESHARK_TERMINAL_HOST: "detached",
        }),
        maxProjects: 1,
        maxSessions: 1,
        idleCloseMs: 60000,
        checkCacheMs: 60000,
        dictation: fakeDictation,
        tools: [],
      },
    );
    const pool = new ConnectionPool({
      app: { name: "test", version: "1.0.0" },
      log: () => {},
      handlers,
    });
    const server = createServer((socket) => pool.accept(socket));
    try {
      server.listen(socketPath);
      await once(server, "listening");
      const first = await connect();
      const session = await startSession(
        first,
        agent,
        undefined,
        agent === "pi" ? "full-access" : "ask",
      );
      await first.client.call("timeline.subscribe", { session });
      await first.client.call("sessions.send", { session, text });
      const requests = await waitForOpenRequests(first, session, count, 10000);
      expect(events).toHaveLength(count);
      function check() {
        const open = liveRequests(sessions(), session);
        expect(open.size).toBe(count);
        for (const [i, item] of requests.entries()) {
          expect(item.details.kind).toBe(kind);
          const request = open.get(item.id);
          expect(request?.kind).toBe(kind);
          for (const value of [events[i], request]) {
            if (agent === "pi") expect(value).toHaveProperty("personOnly", true);
            else expect(value).not.toHaveProperty("personOnly");
          }
        }
      }
      const stored = () =>
        db
          .prepare("SELECT body FROM timeline_items WHERE json_extract(body, '$.kind') = 'request'")
          .all();
      check();
      expect(stored()).toHaveLength(count);
      expect(JSON.stringify(stored())).not.toContain("personOnly");
      first.close();
      await vi.waitFor(() => expect(pool.served).toBe(0), { timeout: 5000 });
      const second = await connect();
      const result = await second.client.call("timeline.subscribe", { session });
      expect(result.items.filter((item) => item.kind === "request")).toEqual(requests);
      check();
      for (const request of requests)
        await second.client.call("sessions.answer", {
          session,
          request: request.id,
          answer:
            kind === "approval"
              ? { kind: "approval", choice: "deny" }
              : { kind: "question", answers: null },
        });
      expect(stored()).toHaveLength(count);
      expect(JSON.stringify(stored())).not.toContain("personOnly");
      second.close();
    } finally {
      pool.stop();
      await server[Symbol.asyncDispose]();
      await Promise.all(stop.map((close) => close()));
      db.close();
    }
  },
  20000,
);
