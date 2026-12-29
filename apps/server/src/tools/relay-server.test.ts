import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync, lstatSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect } from "vite-plus/test";
import { commitAll, initRepository, testGitEnvironment, write } from "../git-test-support.ts";
import {
  addProject,
  connect,
  dataDir,
  entityData,
  folder,
  home,
  root,
  start,
  stop,
  timeline,
  turn,
  useSessionServers,
} from "../test-session-server.ts";
import { sinkVariable } from "../fake-tool-scripts.ts";
import { readEvents } from "../record/test-reading.ts";
import { httpDocs, reply, serveDocs } from "../mcp/http-docs.ts";
import { FakeSink } from "./test-sink.ts";
import { agentRecordsFolder } from "../agent-records.ts";

useSessionServers();

test("the fake reaches each offered server in its worktree and credentials stay in their private files", async () => {
  const env = testGitEnvironment(root);
  initRepository(env, folder);
  write(folder, "file", "original");
  commitAll(env, folder);
  const sink = await FakeSink.open(join(root, "sink.sock"));
  const docs = await httpDocs();
  docs.handle = (request, response) => {
    if (request.body?.method === "tools/call")
      return reply(response, request.body.id, { content: [{ type: "text", text: "OK" }] });
    serveDocs(request, response);
  };
  try {
    const server = await start("sessions", {
      WHALESHARK_TERMINAL_HOST: "detached",
      GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
      GIT_CONFIG_NOSYSTEM: "1",
      [sinkVariable]: sink.path,
    });
    const client = await connect();
    const project = await addProject(client);
    const values = new Map<string, string>();
    for (const name of ["notes", "another"]) {
      const { server } = await client.client.call("mcp.add", {
        name,
        enabled: false,
        transport: {
          kind: "command",
          command: process.execPath,
          args: [fileURLToPath(new URL("../mcp/stdio-notes.ts", import.meta.url))],
          startWithSession: true,
          env: {},
          secretEnv: ["KEY"],
        },
      });
      const value = randomUUID();
      await client.client.call("mcp.setSecret", { id: server.id, kind: "env", name: "KEY", value });
      values.set(value, join(dataDir, "mcp", "secrets", server.id, "env-KEY"));
      await client.client.call("mcp.setSwitch", {
        server: server.id,
        scope: "project",
        id: project,
        on: true,
      });
    }
    const header = randomUUID();
    const { server: http } = await client.client.call("mcp.add", {
      name: "http-docs",
      enabled: true,
      transport: {
        kind: "http",
        url: docs.url,
        auth: "none",
        headers: {},
        secretHeaders: ["Authorization"],
      },
    });
    await client.client.call("mcp.setSecret", {
      id: http.id,
      kind: "header",
      name: "Authorization",
      value: header,
    });
    values.set(header, join(dataDir, "mcp", "secrets", http.id, "header-Authorization"));
    const { session } = await client.client.call("sessions.start", {
      project,
      agent: "fake",
      worktree: { base: { kind: "current" }, hint: "Notes" },
    });
    const { sessionFolder } = await client.client.call("sessions.worktree", {
      session: session.id,
    });
    expect(await turn(client, session.id, "tools-relay")).toBe("done");
    expect(docs.received.some(({ body }) => body?.method === "tools/call")).toBe(true);
    expect(await entityData(client, "settings", "machine")).toMatchObject({
      agentSettingsAccess: "default",
      agentAnswerScope: "started",
    });
    const items = await timeline(client, session.id);
    expect(items).toContainEqual(
      expect.objectContaining({
        kind: "agent",
        text: "notes Notes.lookup-1\nanother Notes.lookup-1\nhttp-docs show_message",
      }),
    );
    const token = sink.toolsMessages()[0]!.token;
    values.set(token, "");
    expect(sink.toolsMessages()).toHaveLength(1);
    expect(JSON.stringify(sink.toolsMessages()).includes(header)).toBe(false);
    expect(docs.received.length).toBeGreaterThanOrEqual(3);
    expect(docs.received.every((call) => call.headers.authorization === header)).toBe(true);
    expect(JSON.stringify(docs.received).includes(token)).toBe(false);
    const pids = readdirSync(join(dataDir, agentRecordsFolder));
    expect(pids).toHaveLength(3);
    const usage = await client.client.call("computer.use", {});
    const resident = pids.map(
      (pid) =>
        Number(readFileSync("/proc/" + pid + "/status", "utf8").match(/^VmRSS:\s+(\d+)/m)?.[1]) *
        1024,
    );
    expect(usage.sessions.find((row) => row.session === session.id)?.bytes).toBeGreaterThan(
      Math.max(...resident),
    );
    for (const pid of pids) {
      for (const file of ["cmdline", "environ"])
        expect(readFileSync("/proc/" + pid + "/" + file).includes(header)).toBe(false);
      expect(readlinkSync("/proc/" + pid + "/cwd")).toBe(sessionFolder);
      expect(readFileSync("/proc/" + pid + "/cmdline").includes(token)).toBe(false);
      expect(readFileSync("/proc/" + pid + "/environ").includes(token)).toBe(false);
    }
    await stop(server);
    const relayed = readEvents(join(dataDir, "record")).filter(
      ({ attributes }) => attributes["whaleshark.quick.operation"] === "mcp",
    );
    expect(relayed.map(({ attributes }) => attributes["mcp.method.name"])).toContain("tools/call");
    for (const [value, only] of values) {
      expect(JSON.stringify([items, server.stderr()]).includes(value)).toBe(false);
      for (const path of [home, dataDir]) {
        for (const file of readdirSync(path, { encoding: "utf8", recursive: true })) {
          const full = join(path, file);
          if (lstatSync(full).isFile())
            expect(readFileSync(full).includes(value)).toBe(full === only);
        }
      }
    }
    expect(readdirSync(join(dataDir, agentRecordsFolder))).toEqual([]);
  } finally {
    await docs.close();
    await sink.close();
  }
}, 30000);
