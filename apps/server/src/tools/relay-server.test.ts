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
import { FakeSink } from "./test-sink.ts";
import { agentRecordsFolder } from "../agent-records.ts";

useSessionServers();

test("the fake reaches each offered server in its worktree and credentials stay in their private files", async () => {
  const env = testGitEnvironment(root);
  initRepository(env, folder);
  write(folder, "file", "original");
  commitAll(env, folder);
  const sink = await FakeSink.open(join(root, "sink.sock"));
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
    const { session } = await client.client.call("sessions.start", {
      project,
      agent: "fake",
      worktree: { base: { kind: "current" }, hint: "Notes" },
    });
    const { sessionFolder } = await client.client.call("sessions.worktree", {
      session: session.id,
    });
    expect(await turn(client, session.id, "tools-relay")).toBe("done");
    const items = await timeline(client, session.id);
    expect(items).toContainEqual(
      expect.objectContaining({
        kind: "agent",
        text: "notes Notes.lookup-1\nanother Notes.lookup-1",
      }),
    );
    const token = sink.toolsMessages()[0]!.token;
    values.set(token, "");
    const pids = readdirSync(join(dataDir, agentRecordsFolder));
    expect(pids).toHaveLength(3);
    for (const pid of pids) {
      expect(readlinkSync("/proc/" + pid + "/cwd")).toBe(sessionFolder);
      expect(readFileSync("/proc/" + pid + "/cmdline").includes(token)).toBe(false);
      expect(readFileSync("/proc/" + pid + "/environ").includes(token)).toBe(false);
    }
    await stop(server);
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
    await sink.close();
  }
}, 30000);
