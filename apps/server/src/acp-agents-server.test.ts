import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorCode } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import type { AcpHooks } from "./acp-hooks.ts";
import { acpTexts } from "./acp-texts.ts";
import { begin, hookSets } from "./acp-server-support.ts";
import { checkTimedOutMessage } from "./agent-checks.ts";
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
  kinds,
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
};

function listing(
  hooks: AcpHooks,
  state: string,
  version: string | null,
  message: string | null = null,
) {
  return {
    id: hooks.id,
    name: hooks.name,
    ...(hooks.setup && {
      setup: {
        install: hooks.setup.install,
        signIn:
          state === "missing" || !hooks.setup.signIn
            ? null
            : {
                command: expect.stringContaining(" " + hooks.setup.signIn.args.join(" ")),
                docs: hooks.setup.install?.docs,
                provider: false,
              },
      },
    }),
    tools: false,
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

async function listed(setup: string) {
  const server = await begin(setup);
  const client = await connect();
  return { server, client, agents: (await client.client.call("agents.list", {})).agents };
}

describe("agents.list", () => {
  test("a ready stand-in is ready, with its version, full access enforced by the app and its declared capabilities", async () => {
    const { agents } = await listed("acp");
    expect(agents).toEqual([
      listing(antigravity, "ready", acpStandInVersion),
      listing(acpTest, "ready", acpStandInVersion),
      listing(copilot, "ready", copilotStandInVersion),
    ]);
  });

  test("a program that is not installed is missing", async () => {
    const { agents } = await listed("acp-missing");
    expect(agents).toEqual(
      hookSets.map((hooks) => listing(hooks, "missing", null, acpTexts.missing(hooks.name))),
    );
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

  test("a version that cannot be read is unknown", async () => {
    const { agents } = await listed("acp-unreadable");
    expect(agents).toEqual(
      hookSets.map((hooks) => listing(hooks, "unknown", null, acpTexts.unknownVersion(hooks.name))),
    );
  });

  test("a version that never comes is unknown after 10 seconds, and the server goes on", async () => {
    const server = await begin("acp-hanging-version");
    const client = await connect();
    const asked = Date.now();
    const { agents } = await client.client.call("agents.list", {});
    const took = Date.now() - asked;
    expect(took).toBeGreaterThanOrEqual(9_000);
    expect(took).toBeLessThan(25_000);
    expect(agents).toEqual(
      hookSets.map((hooks) => listing(hooks, "unknown", null, checkTimedOutMessage)),
    );
    expect(server.stderr()).toMatch(/did not finish within 10 seconds/u);
    expect(await client.client.call("ping", {})).toEqual({});
  });

  test("a signed-out stand-in is signed-out for a hook set with a sign-in check, and ready for one without", async () => {
    const { server, client, agents } = await listed("acp-signed-out");
    expect(agents).toEqual([
      listing(antigravity, "signed-out", acpStandInVersion, acpTexts.signedOut(antigravity.name)),
      listing(acpTest, "ready", acpStandInVersion),
      listing(copilot, "ready", copilotStandInVersion),
    ]);
    expect(agents[0]?.message).toMatch(/sign in to Antigravity/iu);
    const reply = JSON.stringify(await client.client.call("agents.list", {}));
    for (const secret of secrets) {
      expect(reply).not.toContain(secret);
      expect(server.stderr()).not.toContain(secret);
      expect(server.stdout()).not.toContain(secret);
    }
  });

  test("a sign-in check with another exit code is unknown", async () => {
    const { server, agents } = await listed("acp-unknown-sign-in");
    expect(agents).toEqual([
      listing(
        antigravity,
        "unknown",
        acpStandInVersion,
        acpTexts.unknownSignIn("Antigravity", "agy", antigravity.signedIn as never),
      ),
      listing(acpTest, "ready", acpStandInVersion),
      listing(copilot, "ready", copilotStandInVersion),
    ]);
    expect(agents[0]?.message).toContain("`agy login --status`");
    for (const secret of secrets) expect(server.stderr()).not.toContain(secret);
  });

  test("a sign-in check that never ends is unknown after 10 seconds, and the server goes on", async () => {
    const server = await begin("acp-hanging-sign-in");
    const client = await connect();
    const asked = Date.now();
    const { agents } = await client.client.call("agents.list", {});
    const took = Date.now() - asked;
    expect(took).toBeGreaterThanOrEqual(9_000);
    expect(took).toBeLessThan(25_000);
    expect(agents[0]).toMatchObject({
      id: antigravity.id,
      state: "unknown",
      message: checkTimedOutMessage,
    });
    expect(agents[1]).toMatchObject({ id: acpTest.id, state: "ready" });
    expect(server.stderr()).toMatch(/did not finish within 10 seconds/u);
    expect(await client.client.call("ping", {})).toEqual({});
  });

  test("the sign-in output of a ready stand-in is in no reply and no log", async () => {
    const { server, client } = await listed("acp");
    const reply = JSON.stringify(await client.client.call("agents.list", {}));
    for (const secret of secrets) {
      expect(reply).not.toContain(secret);
      expect(server.stderr()).not.toContain(secret);
      expect(server.stdout()).not.toContain(secret);
    }
  });
});

describe("starting a session with an agent that is not ready", () => {
  test.each([
    ["acp-missing", (hooks: AcpHooks) => acpTexts.missing(hooks.name), hookSets],
    ["acp-signed-out", (hooks: AcpHooks) => acpTexts.signedOut(hooks.name), [antigravity]],
  ])(
    "%s: agent_unavailable with the check's message, and no session",
    async (setup, message, among) => {
      await begin(setup);
      const client = await connect();
      const project = await addProject(client);
      for (const hooks of among) {
        expect(
          await refusal(client.client.call("sessions.start", { project, agent: hooks.id })),
        ).toEqual({ code: errorCode.agentUnavailable, message: message(hooks) });
      }
      const snapshot = await client.client.call("directory.subscribe", {});
      expect(snapshot.entities.filter((entity) => entity.kind === "session")).toEqual([]);
    },
  );
});

describe("a program of Antigravity that cannot run after the session started", () => {
  const hooks = antigravity;
  const failedOpen = async (setup: string) => {
    const server = await begin(setup);
    const client = await connect();
    const session = await startSession(client, hooks.id);
    writeFileSync(programChangedFile(dataDir), "");
    const asked = Date.now();
    expect(await turn(client, session, "default")).toBe("error");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "turn-end"]);
    expect(server.stderr()).not.toContain("Started the agent process");
    expect(await client.client.call("ping", {})).toEqual({});
    return { items, took: Date.now() - asked };
  };

  test("not installed: the turn fails with the text and nothing is started", async () => {
    const { items } = await failedOpen("acp-missing-later");
    expect(items[1]).toMatchObject({ outcome: "failed", error: acpTexts.notInstalled(hooks.name) });
  });

  test("too old: the turn fails with a text that names both versions", async () => {
    const { items } = await failedOpen("acp-old-later");
    expect(items[1]).toMatchObject({
      outcome: "failed",
      error: acpTexts.tooOld(hooks.name, acpOldStandInVersion, minimumOf(hooks)),
    });
  });

  test("an unreadable version: the turn fails with a text that says so", async () => {
    const { items } = await failedOpen("acp-unreadable-later");
    expect(items[1]).toMatchObject({
      outcome: "failed",
      error: acpTexts.unreadableVersion(hooks.name),
    });
  });

  test("a version that never comes: the turn fails after at most 10 seconds", async () => {
    const { items, took } = await failedOpen("acp-hanging-version-later");
    expect(items[1]).toMatchObject({
      outcome: "failed",
      error: acpTexts.unreadableVersion(hooks.name),
    });
    expect(took).toBeGreaterThanOrEqual(9_000);
    expect(took).toBeLessThan(20_000);
  });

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

async function production(install?: AcpHooks) {
  const agentHome = join(root, "agent-home");
  const shell = bareLoginShell(agentHome);
  if (install) installStandIn(agentHome, install);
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

describe("the production server", () => {
  test("Grok Build in ~/.local/bin offers auto and full access and starts idle", async () => {
    const { server, client, agents } = await production(grok);
    expect(agents.slice(0, -1).every((a) => a.state === "missing")).toBe(true);
    expect(agents.at(-1)).toEqual({
      ...listing(grok, "ready", "2.0.13"),
      permissionModes: [
        { mode: "auto", enforcedBy: "agent" },
        { mode: "full-access", enforcedBy: "agent" },
      ],
    });
    const project = await addProject(client);
    const { session } = await client.client.call("sessions.start", {
      project,
      agent: "grok",
      mode: "auto",
    });
    expect(session.data).toMatchObject({ agent: "grok", state: "idle" });
    expect(await timeline(client, session.id)).toEqual([]);
    expect(server.stderr()).not.toContain("Started the agent process");
  });

  test("only the stand-in in ~/.local/bin is available as Copilot and starts idle", async () => {
    const { server, client, agents } = await production(copilot);
    expect(agents.map((a) => a.id)).toEqual([
      "claudecode",
      "codex",
      "antigravity",
      "pi",
      "opencode",
      "copilot",
      "grok",
    ]);
    expect(agents.filter((a) => a.id !== "copilot").every((a) => a.state === "missing")).toBe(true);
    expect(agents.at(-2)).toEqual(listing(copilot, "ready", "1.0.125"));
    const project = await addProject(client);
    const { session } = await client.client.call("sessions.start", { project, agent: "copilot" });
    expect(session.data).toMatchObject({ agent: "copilot", state: "idle" });
    expect(await timeline(client, session.id)).toEqual([]);
    expect(server.stderr()).not.toContain("Started the agent process");
  });

  test("lists antigravity after the agents already there, ready with the program in ~/.local/bin, and starts a session with it", async () => {
    const { server, client, agents } = await production(antigravity);
    expect(agents.map((agent) => agent.id)).toEqual([
      "claudecode",
      "codex",
      "antigravity",
      "pi",
      "opencode",
      "copilot",
      "grok",
    ]);
    expect(agents[0]).toMatchObject({ state: "missing" });
    expect(agents[1]).toMatchObject({ state: "missing" });
    expect(agents[2]).toEqual(listing(antigravity, "ready", acpStandInVersion));
    const project = await addProject(client);
    const { session } = await client.client.call("sessions.start", {
      project,
      agent: "antigravity",
    });
    expect(session.data).toMatchObject({ agent: "antigravity", state: "idle" });
    expect(server.stderr()).not.toContain("Started the agent process");
    expect(known(await timeline(client, session.id))).toEqual([]);
  });

  test("lists antigravity as missing on a machine without it, and refuses to start a session with it", async () => {
    const { client, agents } = await production();
    expect(agents.map((agent) => agent.id)).toEqual([
      "claudecode",
      "codex",
      "antigravity",
      "pi",
      "opencode",
      "copilot",
      "grok",
    ]);
    expect(agents[2]).toEqual(
      listing(antigravity, "missing", null, acpTexts.missing(antigravity.name)),
    );
    const project = await addProject(client);
    expect(
      await refusal(client.client.call("sessions.start", { project, agent: "antigravity" })),
    ).toEqual({ code: errorCode.agentUnavailable, message: acpTexts.missing(antigravity.name) });
  });
});
