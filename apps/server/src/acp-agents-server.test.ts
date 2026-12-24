import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorCode } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import type { AcpHooks } from "./acp-hooks.ts";
import { acpTexts } from "./acp-texts.ts";
import { begin, hookSets } from "./acp-server-support.ts";

import { antigravity } from "./antigravity.ts";
import { grok } from "./grok.ts";
import { copilot } from "./copilot.ts";
import { formatVersion, type Version } from "./agent-versions.ts";
import { acpTest } from "./test-acp-hooks.ts";
import {
  addProject,
  agentPids,
  connect,
  dataDir,
  home,
  known,
  refusal,
  root,
  startSession,
  timeline,
  turn,
  useSessionServers,
} from "./test-session-server.ts";
import {
  acpOldStandInVersion,
  acpStandInPath,
  acpStandInVersion,
  copilotStandInVersion,
  acpVersions,
  programChangedFile,
} from "./test-setups.ts";
import type { ProtocolClient } from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });

useSessionServers();

const secrets = ["stand-in-secret@example.com"];

const minimumOf = (hooks: AcpHooks) =>
  formatVersion(
    (acpVersions as Readonly<Record<string, Version>>)[hooks.minimumVersion] as Version,
  );

const noCapabilities = {
  steer: false,
  models: false,
  compact: false,
  contextUsage: false,
  limits: false,
  limitStop: false,
  spendReset: false,
  subagents: false,
  stopSubagent: false,
  relayedServers: false,
  commands: false,
  images: false,
  files: false,
  audio: false,
  sideChat: false,
};

function listing(
  hooks: AcpHooks,
  state: string,
  version: string | null,
  message: string | null = null,
) {
  const install = hooks.setup?.install;
  return {
    id: hooks.id,
    name: hooks.name,
    ...(hooks.setup && {
      setup: {
        install: install && {
          command:
            state === "missing" || !install.update
              ? install.command
              : expect.stringContaining(" " + install.update.join(" ")),
          docs: install.docs,
          unattended: true,
        },
        signIn:
          state === "missing" || !hooks.setup.signIn
            ? null
            : {
                command: expect.stringContaining(" " + hooks.setup.signIn.args.join(" ")),
                docs: install?.docs,
                provider: false,
                steps: true,
              },
      },
    }),
    tools: false,
    canWriteTitles: false,
    permissionModes: [
      ...(hooks === antigravity
        ? [
            { mode: "accept-edits", enforcedBy: "agent" },
            { mode: "auto", enforcedBy: "agent" },
          ]
        : []),
      ...(hooks === copilot
        ? [
            { mode: "ask", enforcedBy: "agent" },
            { mode: "auto", enforcedBy: "agent" },
            { mode: "full-access", enforcedBy: "agent" },
          ]
        : [{ mode: "full-access", enforcedBy: "app" }]),
    ],
    capabilities:
      hooks === antigravity
        ? { ...noCapabilities, models: true, limits: true, images: true, contextUsage: true }
        : hooks === copilot
          ? {
              ...noCapabilities,
              models: true,
              limits: true,
              commands: true,
              compact: true,
              contextUsage: true,
            }
          : hooks === grok
            ? { ...noCapabilities, models: true, limits: true }
            : noCapabilities,
    state,
    version,
    message,
  };
}

async function expectRefused(
  client: ProtocolClient,
  among: readonly AcpHooks[],
  message: (name: string) => string,
) {
  const project = await addProject(client);
  for (const hooks of among) {
    expect(
      await refusal(client.client.call("sessions.start", { project, agent: hooks.id })),
    ).toEqual({ code: errorCode.agentUnavailable, message: message(hooks.name) });
  }
  const snapshot = await client.client.call("directory.subscribe", {});
  expect(snapshot.entities.filter((entity) => entity.kind === "session")).toEqual([]);
}

async function listed(setup: string) {
  const server = await begin(setup);
  const client = await connect();
  return { server, client, agents: (await client.client.call("agents.list", {})).agents };
}

describe("agents.list", () => {
  test("ACP agents without verified title isolation cannot be machine title writers", async () => {
    const { client, agents } = await listed("every-agent");
    for (const { id } of [grok, copilot, antigravity]) {
      expect(agents.find((agent) => agent.id === id)).toMatchObject({
        state: "ready",
        canWriteTitles: false,
      });
      expect(
        await refusal(
          client.client.call("settings.update", {
            titleWriter: { agent: id, model: null, thinkingLevel: null },
          }),
        ),
      ).toEqual({ code: errorCode.invalidParams, message: "This agent cannot write titles." });
    }
  });

  test("a ready stand-in is ready, with its version, its modes and its declared capabilities, and its sign-in output is in no reply and no log", async () => {
    const { server, agents } = await listed("acp");
    expect(agents).toEqual([
      listing(antigravity, "ready", acpStandInVersion),
      listing(acpTest, "ready", acpStandInVersion),
      listing(copilot, "ready", copilotStandInVersion),
    ]);
    for (const secret of secrets) {
      expect(JSON.stringify(agents)).not.toContain(secret);
      expect(server.stderr()).not.toContain(secret);
      expect(server.stdout()).not.toContain(secret);
    }
  });

  test("a program that is not installed is missing, and a session with it is refused with the same text", async () => {
    const { client, agents } = await listed("acp-missing");
    expect(agents).toEqual(
      hookSets.map((hooks) => listing(hooks, "missing", null, acpTexts.missing(hooks.name))),
    );
    await expectRefused(client, hookSets, acpTexts.missing);
  });

  test("an old version is outdated, with a message that names both versions", async () => {
    const { agents } = await listed("acp-old");
    expect(agents).toEqual(
      hookSets.map((hooks) =>
        listing(
          hooks,
          "outdated",
          acpOldStandInVersion,
          acpTexts.outdated(hooks.name, acpOldStandInVersion, minimumOf(hooks)),
        ),
      ),
    );
    expect(agents[0]?.message).toMatch(/0\.9\.0.*1\.5\.29.*Update Antigravity/u);
  });

  test("a signed-out stand-in is signed-out for a hook set with a sign-in check, ready for one without, and a session with it is refused", async () => {
    const { server, client, agents } = await listed("acp-signed-out");
    expect(agents).toEqual([
      listing(antigravity, "signed-out", acpStandInVersion, acpTexts.signedOut(antigravity.name)),
      listing(acpTest, "ready", acpStandInVersion),
      listing(copilot, "signed-out", copilotStandInVersion, acpTexts.signedOut(copilot.name)),
    ]);
    expect(agents[0]?.message).toMatch(/signed in to Antigravity/iu);
    for (const secret of secrets) {
      expect(JSON.stringify(agents)).not.toContain(secret);
      expect(server.stderr()).not.toContain(secret);
      expect(server.stdout()).not.toContain(secret);
    }
    await expectRefused(client, [antigravity, copilot], acpTexts.signedOut);
  });
});

describe("a program of Antigravity that is removed after the session started", () => {
  const hooks = antigravity;
  test("installed again: the next send starts it, and the next check after the cache shows it ready", async () => {
    const server = await begin("acp-missing-later-short-cache");
    const client = await connect();
    const session = await startSession(client, hooks.id);
    const state = async () =>
      (await client.client.call("agents.list", {})).agents.find((agent) => agent.id === hooks.id)
        ?.state;
    writeFileSync(programChangedFile(dataDir), "");
    await vi.waitFor(async () => expect(await state()).toBe("missing"), {
      timeout: 10_000,
      interval: 50,
    });
    expect(await turn(client, session, "default")).toBe("error");
    expect(server.stderr()).not.toContain("Started the agent process");

    rmSync(programChangedFile(dataDir));
    expect(await turn(client, session, "default")).toBe("done");
    expect(agentPids(server, session)).toHaveLength(1);
    await vi.waitFor(async () => expect(await state()).toBe("ready"), {
      timeout: 10_000,
      interval: 50,
    });
  });
});

function executable(path: string, text: string): void {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

function bareLoginShell(agentHome: string): string {
  const tools = join(root, "tools");
  const empty = join(root, "empty");
  for (const folder of [tools, empty, agentHome]) mkdirSync(folder, { recursive: true });
  executable(
    join(tools, "env"),
    `#!/bin/sh\nexec /usr/bin/env -i HOME=${agentHome} PATH=${empty} /usr/bin/env "$@"\n`,
  );
  const shell = join(root, "login-shell");
  executable(shell, `#!/bin/sh\nPATH=${tools} exec /bin/sh -c "$3"\n`);
  return shell;
}

function installStandIn(agentHome: string, hooks: AcpHooks): void {
  const bin = join(agentHome, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  executable(
    join(bin, hooks.program.file),
    `#!/bin/sh\nexec ${process.execPath} --disable-sigusr1 ${acpStandInPath} ${minimumOf(hooks)} 0 resume,close "$@"\n`,
  );
}

async function production(...installs: AcpHooks[]) {
  const agentHome = join(root, "agent-home");
  const shell = bareLoginShell(agentHome);
  for (const hooks of installs) installStandIn(agentHome, hooks);
  const serverBin = join(root, "server-bin");
  mkdirSync(serverBin);
  const server = await begin("production", {
    SHELL: shell,
    PATH: `${serverBin}:/usr/bin:/bin`,
    HOME: home,
  });
  const client: ProtocolClient = await connect();
  return { server, client, agents: (await client.client.call("agents.list", {})).agents };
}

test("the production server lists Antigravity and Grok Build from ~/.local/bin after the agents already there, with their modes, and starts idle sessions with them", async () => {
  const { server, client, agents } = await production(antigravity, grok);
  expect(agents.map((agent) => agent.id)).toEqual([
    "claudecode",
    "codex",
    "antigravity",
    "pi",
    "opencode",
    "copilot",
    "grok",
  ]);
  expect(
    agents
      .filter((agent) => agent.id !== "antigravity" && agent.id !== "grok")
      .every((agent) => agent.state === "missing"),
  ).toBe(true);
  expect(agents[2]).toEqual(listing(antigravity, "ready", acpStandInVersion));
  expect(agents.at(-1)).toEqual({
    ...listing(grok, "ready", "2.0.13"),
    permissionModes: [
      { mode: "auto", enforcedBy: "agent" },
      { mode: "full-access", enforcedBy: "agent" },
    ],
  });
  const project = await addProject(client);
  for (const [agent, mode] of [
    ["antigravity", undefined],
    ["grok", "auto"],
  ] as const) {
    const { session } = await client.client.call("sessions.start", {
      project,
      agent,
      ...(mode && { mode }),
    });
    expect(session.data).toMatchObject({ agent, state: "idle" });
    expect(known(await timeline(client, session.id))).toEqual([]);
  }
  expect(server.stderr()).not.toContain("Started the agent process");
});
