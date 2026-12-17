import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorCode } from "@whaleshark/protocol";
import { beforeAll, describe, expect, test, vi } from "vite-plus/test";
import { missingMessage, signedOutMessage } from "./claude-code.ts";
import {
  addProject,
  connect,
  home,
  refusal,
  root,
  start,
  startSession,
  useSessionServers,
} from "./test-session-server.ts";
import { codexStandInVersion, standInVersion } from "./test-setups.ts";
import type { ProtocolClient, ServerProcess } from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });

const claudeCodeModes = [
  { mode: "ask", enforcedBy: "agent" },
  { mode: "accept-edits", enforcedBy: "agent" },
  { mode: "auto", enforcedBy: "agent" },
  { mode: "full-access", enforcedBy: "agent" },
];

const codexRow = {
  id: "codex",
  name: "Codex",
  setup: expect.objectContaining({ install: expect.any(Object) }),
  tools: true,
  permissionModes: ["ask", "accept-edits", "auto", "full-access"].map((mode) => ({
    mode,
    enforcedBy: "agent",
  })),
  capabilities: {
    models: true,
    compact: true,
    contextUsage: true,
    limits: true,
    limitStop: true,
    spendReset: true,
    subagents: true,
    stopSubagent: false,
    relayedServers: true,
    steer: true,
    images: true,
    files: true,
    audio: false,
    commands: true,
  },
};

const secrets = ["stand-in-secret@example.com", "Stand-in secret org"];

describe("agents.list on one server", () => {
  useSessionServers("all");

  let server: ServerProcess;
  let client: ProtocolClient;

  beforeAll(async () => {
    server = await start("sessions");
    client = await connect();
  });

  test("gives the fake and Claude Code as ready, with the version Claude Code reported", async () => {
    const { agents } = await client.client.call("agents.list", {});
    expect(agents.slice(0, 2)).toEqual([
      {
        id: "fake",
        name: expect.any(String),
        tools: true,
        permissionModes: [
          { mode: "ask", enforcedBy: "agent" },
          { mode: "accept-edits", enforcedBy: "agent" },
          { mode: "full-access", enforcedBy: "agent" },
        ],
        capabilities: {
          models: true,
          compact: true,
          contextUsage: true,
          limits: true,
          limitStop: true,
          spendReset: true,
          subagents: true,
          stopSubagent: true,
          relayedServers: true,
          steer: true,
          images: true,
          files: true,
          audio: false,
          commands: true,
        },
        state: "ready",
        version: null,
        message: null,
      },
      {
        id: "claudecode",
        name: "Claude Code",
        setup: expect.objectContaining({ install: expect.any(Object) }),
        tools: true,
        permissionModes: claudeCodeModes,
        capabilities: {
          models: true,
          compact: true,
          contextUsage: true,
          limits: true,
          limitStop: true,
          spendReset: false,
          subagents: true,
          stopSubagent: true,
          relayedServers: true,
          steer: true,
          images: true,
          files: true,
          audio: false,
          commands: true,
        },
        state: "ready",
        version: standInVersion,
        message: null,
      },
    ]);
    expect(agents.every((agent) => agent.state === "ready")).toBe(true);
  });

  test("nothing of the account in the status is in the reply or the server's log", async () => {
    const reply = JSON.stringify(await client.client.call("agents.list", {}));
    for (const secret of secrets) {
      expect(reply).not.toContain(secret);
      expect(server.stderr()).not.toContain(secret);
      expect(server.stdout()).not.toContain(secret);
    }
  });
});

describe("Claude Code signed out", () => {
  useSessionServers();

  test("is listed signed-out with its version and a message that says what to do, and a start is agent_unavailable with that message and adds no session", async () => {
    await start("claude-code-signed-out");
    const client = await connect();
    expect((await client.client.call("agents.list", {})).agents).toEqual([
      expect.objectContaining({
        id: "claudecode",
        permissionModes: claudeCodeModes,
        state: "signed-out",
        version: standInVersion,
        message: signedOutMessage,
      }),
    ]);
    expect(signedOutMessage).toMatch(/sign in to Claude Code/i);
    const project = await addProject(client);
    expect(
      await refusal(client.client.call("sessions.start", { project, agent: "claudecode" })),
    ).toEqual({ code: errorCode.agentUnavailable, message: signedOutMessage });
    const snapshot = await client.client.call("directory.subscribe", {});
    expect(snapshot.entities.filter((entity) => entity.kind === "session")).toEqual([]);
  });
});

function executable(path: string, text: string): void {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

function bareLoginShell(path?: string): string {
  const tools = join(root, "tools");
  const empty = join(root, "empty");
  const agentHome = join(root, "agent-home");
  for (const folder of [tools, empty, agentHome]) mkdirSync(folder);
  executable(
    join(tools, "env"),
    `#!/bin/sh\nexec /usr/bin/env -i HOME=${agentHome} PATH=${path ?? empty} /usr/bin/env "$@"\n`,
  );
  const shell = join(root, "login-shell");
  executable(shell, `#!/bin/sh\nPATH=${tools} exec /bin/sh -c "$3"\n`);
  return shell;
}

describe("the production server on a machine without Claude Code", () => {
  useSessionServers();

  test("lists claudecode as missing and refuses to start a session with it", async () => {
    const serverBin = join(root, "server-bin");
    mkdirSync(serverBin);
    executable(join(serverBin, "claude"), "#!/bin/sh\nexit 1\n");
    await start("production", {
      SHELL: bareLoginShell(),
      PATH: `${serverBin}:/usr/bin:/bin`,
      HOME: home,
    });
    const client = await connect();
    const { agents } = await client.client.call("agents.list", {});
    expect(agents.filter((agent) => agent.id !== "antigravity")).toEqual([
      {
        id: "claudecode",
        name: "Claude Code",
        setup: expect.objectContaining({ install: expect.any(Object) }),
        tools: true,
        permissionModes: claudeCodeModes,
        capabilities: {
          models: true,
          compact: true,
          contextUsage: true,
          limits: true,
          limitStop: true,
          spendReset: true,
          subagents: true,
          stopSubagent: true,
          relayedServers: true,
          steer: true,
          images: true,
          files: true,
          audio: false,
          commands: true,
        },
        state: "missing",
        version: null,
        message: expect.stringContaining("not installed"),
      },
      {
        ...codexRow,
        state: "missing",
        version: null,
        message: expect.stringContaining("not installed"),
      },
      expect.objectContaining({ id: "pi", state: "missing" }),
      {
        id: "opencode",
        name: "OpenCode",
        setup: expect.objectContaining({ install: expect.any(Object) }),
        tools: false,
        permissionModes: [
          { mode: "ask", enforcedBy: "agent" },
          { mode: "accept-edits", enforcedBy: "agent" },
          { mode: "full-access", enforcedBy: "agent" },
        ],
        capabilities: {
          models: true,
          compact: true,
          contextUsage: true,
          limits: true,
          limitStop: true,
          spendReset: false,
          subagents: false,
          stopSubagent: false,
          relayedServers: false,
          steer: true,
          images: true,
          files: true,
          audio: false,
          commands: true,
        },
        state: "missing",
        version: null,
        message: "OpenCode is not installed on this connection. Install it, then check again.",
      },
      expect.objectContaining({ id: "copilot", state: "missing" }),
      expect.objectContaining({ id: "grok", state: "missing" }),
    ]);
    const project = await addProject(client);
    expect(
      await refusal(client.client.call("sessions.start", { project, agent: "claudecode" })),
    ).toMatchObject({ code: errorCode.agentUnavailable, message: missingMessage });
    const snapshot = await client.client.call("directory.subscribe", {});
    expect(snapshot.entities.filter((entity) => entity.kind === "session")).toEqual([]);
  });
});

describe("the production server with Codex installed", () => {
  useSessionServers();

  test("lists codex after claudecode, and starts a session with it without sending it a message", async () => {
    const serverBin = join(root, "server-bin");
    const programs = join(root, "programs");
    mkdirSync(serverBin);
    mkdirSync(programs);
    executable(join(serverBin, "codex"), "#!/bin/sh\nexit 1\n");
    executable(
      join(programs, "codex"),
      `#!/bin/sh\ncase "$1" in\n  --version) echo "codex-cli ${codexStandInVersion}" ;;\n  login) exit 0 ;;\n  *) exit 1 ;;\nesac\n`,
    );
    const server = await start("production", {
      SHELL: bareLoginShell(programs),
      PATH: `${serverBin}:/usr/bin:/bin`,
      HOME: home,
    });
    const client = await connect();
    const { agents } = await client.client.call("agents.list", {});
    expect(agents.map((agent) => agent.id)).toEqual([
      "claudecode",
      "codex",
      "antigravity",
      "pi",
      "opencode",
      "copilot",
      "grok",
    ]);
    expect(agents[1]).toEqual({
      ...codexRow,
      state: "ready",
      version: codexStandInVersion,
      message: null,
    });
    const session = await startSession(client, "codex");
    expect(session).toEqual(expect.any(String));
    const snapshot = await client.client.call("directory.subscribe", {});
    expect(snapshot.entities.filter((entity) => entity.kind === "session")).toHaveLength(1);
    expect(server.stderr()).not.toContain("Started the agent process");
  });
});
