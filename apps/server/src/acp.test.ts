import { plainText } from "./clean-text.ts";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  readdirSync,
  readFileSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vite-plus/test";
import type { AgentAdapter, AdapterTools } from "./adapter.ts";
import { acpAdapter, clientCapabilities, locateProgram, type AcpProgram } from "./acp.ts";
import type { AcpHooks } from "./acp-hooks.ts";
import { closingText } from "./acp-stand-in-scripts.ts";
import { acpTexts } from "./acp-texts.ts";
import { antigravity } from "./antigravity.ts";
import { copilot } from "./copilot.ts";
import { readProgramVersion } from "./agent-versions.ts";
import { conversationHooks, acpTest } from "./test-acp-hooks.ts";
import { TestClock } from "./test-sessions.ts";
import {
  acpOldStandInVersion,
  acpStandIn,
  acpStandInVersion,
  acpVersions,
  toolsHooks,
  type AcpStandInCapability,
} from "./test-setups.ts";
import {
  agentTexts,
  env,
  exits,
  failure,
  home,
  install,
  itemsOf,
  minimumOf,
  native,
  onPath,
  openWith,
  project,
  root,
  sent,
  turnEnd,
  turnEnds,
  useAcpFolders,
  wait,
  type Opened,
} from "./acp-test-support.ts";

useAcpFolders();

class CountingClock extends TestClock {
  started = 0;

  override setTimeout(callback: () => void, ms: number): unknown {
    this.started++;
    return super.setTimeout(callback, ms);
  }
}

const hookSets: readonly AcpHooks[] = [antigravity, acpTest];

describe("finding the program", () => {
  const hooks = antigravity;
  const file = hooks.program.file;

  test("a program on the PATH or only in ~/.local/bin is found", () => {
    const onThePath = install(onPath, file);
    expect(locateProgram(hooks, { PATH: onPath, HOME: home })).toEqual({
      command: onThePath,
      args: [],
    });
    rmSync(onThePath);
    const path = install(native, file);
    expect(locateProgram(hooks, { PATH: onPath, HOME: home })).toEqual({ command: path, args: [] });
    expect(locateProgram(hooks, { HOME: home })).toEqual({ command: path, args: [] });
  });

  test("a program in a folder of the hook set's own is found after the other two", () => {
    const own = join(root, "own");
    mkdirSync(own);
    const own_hooks = { ...hooks, program: { file, folders: [own] } };
    const path = install(own, file);
    expect(locateProgram(own_hooks, { PATH: onPath, HOME: home })).toEqual({
      command: path,
      args: [],
    });
    const later = install(native, file);
    expect(locateProgram(own_hooks, { PATH: onPath, HOME: home })?.command).toBe(later);
  });

  test("a program in none of them, a folder with its name or a file that is not executable is not found", () => {
    expect(locateProgram(hooks, { PATH: onPath, HOME: home })).toBeUndefined();
    mkdirSync(join(onPath, file));
    writeFileSync(join(native, file), "#!/bin/sh\n");
    chmodSync(join(native, file), 0o644);
    expect(locateProgram(hooks, { PATH: onPath, HOME: home })).toBeUndefined();
  });

  test("a program on the PATH comes before one in ~/.local/bin, and an earlier PATH folder before a later", () => {
    install(native, file);
    const second = join(root, "second");
    mkdirSync(second);
    install(second, file);
    const first = install(onPath, file);
    expect(locateProgram(hooks, { PATH: `${onPath}:${second}`, HOME: home })?.command).toBe(first);
    expect(locateProgram(hooks, { PATH: `${second}:${onPath}`, HOME: home })?.command).toBe(
      join(second, file),
    );
  });
});

describe("the adapter's members", () => {
  test("each hook set offers its modes in ladder order, with only full access enforced by the app", async () => {
    for (const hooks of [...hookSets, copilot]) {
      const adapter = acpAdapter(hooks, { versions: acpVersions, locate: () => undefined });
      expect(adapter.id).toBe(hooks.id);
      expect(adapter.name).toBe(hooks.name);
      expect(adapter.permissionModes).toEqual([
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
      ]);
      expect(adapter.capabilities).toEqual({
        models: hooks === antigravity || hooks === copilot,
        compact: hooks === copilot,
        contextUsage: hooks === antigravity || hooks === copilot,
        limits: hooks === copilot || hooks === antigravity,
        limitStop: false,
        spendReset: false,
        subagents: false,
        stopSubagent: false,
        relayedServers: false,
        steer: false,
        commands: hooks === copilot,
        images: hooks === antigravity,
        files: false,
        audio: false,
      });
      expect(adapter.tools).toBeUndefined();
      expect(adapter).not.toHaveProperty("title");
      if (hooks === copilot || hooks === antigravity)
        expect(adapter).toHaveProperty("readLimits", expect.any(Function));
      else expect(adapter).not.toHaveProperty("readLimits");
      expect(adapter).not.toHaveProperty("spendReset");
      const listing = adapter.listModels({
        clean: plainText,
        env: {},
        signal: new AbortController().signal,
      });
      if (hooks === antigravity || hooks === copilot)
        await expect(listing).rejects.toThrow(/could not list/);
      else expect(await listing).toEqual([]);
    }
  });

  test("a hook set whose minimum version has no entry is refused at construction", () => {
    const entry = new RegExp(`no entry ${acpTest.minimumVersion}`, "u");
    expect(() => acpAdapter(acpTest)).toThrow(entry);
    expect(() => acpAdapter(acpTest, { versions: {} })).toThrow(entry);
    expect(() => acpAdapter(antigravity)).not.toThrow();
  });
});

describe("the check of Antigravity", () => {
  const hooks = antigravity;
  const signal = () => new AbortController().signal;

  function checker(program: AcpProgram | undefined, clock = new TestClock()) {
    const adapter = acpAdapter(hooks, { locate: () => program, clock, versions: acpVersions });
    return {
      clock,
      check: (abort = signal()) => adapter.check({ clean: plainText, env: env(), signal: abort }),
    };
  }

  const name = hooks.name;

  test("a version that does not come in 10 seconds is unknown, its program is ended, and an aborted check gives unknown at once", async () => {
    const made = checker(acpStandIn({ version: "hang" }));
    const result = made.check();
    made.clock.advance(10_000);
    expect(await result).toEqual({
      state: "unknown",
      version: null,
      message: acpTexts.unknownVersion(name),
    });
    const controller = new AbortController();
    const aborted = checker(acpStandIn({ version: "hang" })).check(controller.signal);
    controller.abort();
    expect(await aborted).toMatchObject({ state: "unknown", version: null });
  });

  test("any other code, a program that cannot run and a hang are unknown", async () => {
    const result = await checker(acpStandIn({ signInExit: 2 })).check();
    expect(result).toEqual({
      state: "unknown",
      version: acpStandInVersion,
      message: `Whaleshark could not tell whether you are signed in to ${name}. Check that \`${[hooks.program.file, ...(hooks.signedIn?.args ?? [])].join(" ")}\` runs, then check again.`,
    });
    const clock = new CountingClock();
    const made = checker(acpStandIn({ signInExit: "hang" }), clock);
    const hung = made.check();
    await vi.waitFor(() => expect(clock.started).toBe(2), wait);
    expect(clock.pending).toBe(1);
    clock.advance(10_000);
    expect(await hung).toMatchObject({ state: "unknown", version: acpStandInVersion });
  });

  test("the sign-in check gives the program nowhere to print to", async () => {
    const body = `#!/bin/sh
if [ "$1" = "--version" ]; then echo 9.9.9; exit; fi
[ /dev/stdout -ef /dev/null ] && [ /dev/stderr -ef /dev/null ] || exit 7
`;
    const program = { command: install(onPath, "silent", body), args: [] };
    expect(await checker(program).check()).toEqual({ state: "ready", version: "9.9.9" });
  });
});

describe("opening a session of Antigravity", () => {
  const hooks = antigravity;
  const name = hooks.name;

  test("a program that is not found, a project that is not trusted or a folder that is not there fails the open, and runs nothing", async () => {
    await expect(openWith(hooks, { program: undefined })).rejects.toThrow(
      acpTexts.notInstalled(name),
    );
    const marker = join(root, "ran");
    const program = {
      command: install(onPath, "fake", `#!/bin/sh\ntouch ${marker}\necho 1.5.29\n`),
      args: [],
    };
    await expect(openWith(hooks, { program, trusted: false })).rejects.toThrow(
      acpTexts.untrusted(name),
    );
    expect(existsSync(marker)).toBe(false);
    const adapter = acpAdapter(hooks, { locate: () => acpStandIn(), versions: acpVersions });
    await expect(
      adapter.open({
        sessionId: "s",
        folder: join(root, "nowhere"),
        trusted: true,
        env: env(),
      } as unknown as Parameters<AgentAdapter["open"]>[0]),
    ).rejects.toThrow("Cannot start the agent in");
  });

  test("an older version fails the open naming both versions, a newer one does not", async () => {
    const minimum = minimumOf(hooks);
    await expect(
      openWith(hooks, { program: acpStandIn({ version: acpOldStandInVersion }) }),
    ).rejects.toThrow(acpTexts.tooOld(name, acpOldStandInVersion, minimum));
    await expect(
      openWith(hooks, { program: acpStandIn({ version: "9.9.9" }) }),
    ).resolves.toBeDefined();
  });
});

describe("the client's offer to Antigravity", () => {
  const hooks = antigravity;
  test("the process starts in the session's folder with the hook set's arguments and base mode, and initialize carries exactly the client's offer", async () => {
    const run = await openWith(hooks);
    await run.session.startTurn("env", []);
    await turnEnd(run);
    const [text] = agentTexts(run);
    const line = (text ?? "").split("\n").find((each) => each.startsWith("initialize: "));
    const params = JSON.parse((line ?? "").slice("initialize: ".length)) as Record<string, unknown>;
    expect(params).toEqual({
      protocolVersion: 1,
      clientInfo: {
        name: "whaleshark",
        title: "Whaleshark",
        version: expect.stringMatching(/^\d+\.\d+\.\d+/u),
      },
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        auth: { terminal: false },
        session: { notices: {}, compaction: {} },
        elicitation: { form: {} },
      },
    });
    expect(clientCapabilities).toEqual(params.clientCapabilities);
    expect(text).toContain(`cwd: ${run.folder}`);
    expect(text).toContain(`args: ${hooks.args.join(" ")}\n`);
    expect(text).toContain(`mode: ${hooks.fullAccessBase}`);
  });
});

const muteLater = {
  startScript: "mute-later",
  program: acpStandIn({ capabilities: ["resume"] }),
};

describe("a turn of Antigravity", () => {
  const hooks = antigravity;
  const name = hooks.name;

  test("the reference is reported once, the first message names the hook set and its model, and a close reports the exit once", async () => {
    const run = await openWith(hooks);
    await run.session.startTurn("default", []);
    expect((await turnEnd(run)).type).toBe("turn-ended");
    await run.session.startTurn("default", []);
    await vi.waitFor(
      () => expect(run.events.filter((e) => e.type === "turn-ended")).toHaveLength(2),
      wait,
    );
    const references = run.events.filter((event) => event.type === "reference");
    expect(references).toHaveLength(1);
    expect(references[0]).toMatchObject({
      reference: expect.stringMatching(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u),
    });
    expect(run.events.filter((e) => e.type === "turn-ended")).toEqual([
      { type: "turn-ended", outcome: "done" },
      { type: "turn-ended", outcome: "done" },
    ]);
    expect(itemsOf(run, "agent")[0]).toMatchObject({
      author: name,
      model: "Model gemini-4-neon",
      streaming: true,
    });
    expect(exits(run)).toEqual([]);
    await run.session.close();
    await run.session.close();
    expect(exits(run)).toHaveLength(1);
  });

  test("updates written after a turn's end never enter the next turn, though its prompt waits already, and one line counts them", async () => {
    const run = await openWith(hooks);
    await run.session.startTurn("late", []);
    await turnEnd(run);
    const since = run.events.length;
    await run.session.startTurn("history", []);
    await turnEnd(run, since);
    expect(JSON.stringify(run.events)).not.toContain("Late chunk");
    expect(agentTexts(run)).toEqual(["The turn is over.", "Earlier turns in this session: 1."]);
    expect(run.logs.filter((line) => line.includes("came after the turn ended"))).toEqual([
      expect.stringMatching(
        /^2 updates came after the turn ended and were dropped in session s\d+$/u,
      ),
    ]);
  });

  test("an agent that answers nothing between two turns holds the second for 1 second, and is not asked again", async () => {
    const clock = new CountingClock();
    const run = await openWith(hooks, { ...muteLater, clock });
    await run.session.startTurn("history", []);
    await turnEnd(run);
    const started = clock.started;
    const second = run.session.startTurn("history", []);
    await vi.waitFor(() => expect(clock.started).toBe(started + 1), wait);
    clock.advance(999);
    expect(clock.pending).toBe(1);
    expect(sent(run, "session/prompt")).toHaveLength(1);
    clock.advance(1);
    await second;
    await vi.waitFor(() => expect(agentTexts(run)).toHaveLength(2), wait);
    await vi.waitFor(() => expect(turnEnds(run)).toHaveLength(2), wait);
    await run.session.startTurn("history", []);
    await vi.waitFor(() => expect(turnEnds(run)).toHaveLength(3), wait);
    expect(clock.started).toBe(started + 1);
  });

  test("a line that is not JSON, an unknown id and a 17 MiB line each drop, the file write is refused, and the turn goes on", async () => {
    const run = await openWith(hooks);
    await run.session.startTurn("malformed", []);
    expect(await turnEnd(run)).toEqual({ type: "turn-ended", outcome: "done" });
    expect(agentTexts(run)).toEqual([
      "Only this message is valid.",
      "The file write was answered with -32601.",
    ]);
    expect(run.drops).toHaveLength(5);
    expect(run.drops).toContain("a line from the agent that is not JSON");
    expect(run.drops).toContain("a line from the agent over 16 MiB");
    expect(run.drops).toContain("a response to a request that was not sent or is answered already");
    expect(run.logs.filter((line) => line.includes("Refused a request"))).toHaveLength(1);
    expect(run.raw).toContain("(a line over 16 MiB was left out)");
  });
});

describe("permission requests to Antigravity", () => {
  const hooks = antigravity;
  test("the once option is chosen by its kind; a shared or too long id, another session's request or no once option is never chosen; a missing allow-once adds a notice", async () => {
    const run = await openWith(hooks);
    const notice = { kind: "notice", text: acpTexts.permissionNotGranted(hooks.name) };
    for (const [options, chosen, notices] of [
      ["", "allow_once", []],
      [" allow_always,reject_always,reject_once,allow_once", "allow_once", []],
      [" allow_once:shared,allow_always:shared,reject_once", "reject_once", [notice]],
      [" allow_once:shared,allow_always:shared", "cancelled", [notice]],
      [" allow_always,reject_once:shared,reject_always:shared", "cancelled", [notice]],
      [" allow_once,reject_once elsewhere", "cancelled", []],
      [" allow_always,reject_once", "reject_once", [notice]],
      [" allow_always,reject_always", "cancelled", [notice]],
      [" allow_once:long,reject_once", "reject_once", [notice]],
    ] as const) {
      const since = run.events.length;
      await run.session.startTurn("ask" + options, []);
      await turnEnd(run, since);
      const added = { ...run, events: run.events.slice(since) };
      expect(agentTexts(added), options).toEqual([acpTextsAsked(chosen)]);
      expect(itemsOf(added, "notice"), options).toEqual(notices);
    }
  });
});

function acpTextsAsked(outcome: string): string {
  return `The permission was answered with ${outcome}.`;
}

describe("failing to open the process of Antigravity", () => {
  const hooks = antigravity;
  const name = hooks.name;

  test("an error answer to initialize fails the turn with the agent's text, and the exit comes after", async () => {
    const run = await openWith(hooks, { startScript: "startup" });
    const rejected = failure(run, "default").then((text) => ({
      text,
      exitsBefore: exits(run).length,
    }));
    expect(await rejected).toEqual({
      text: "The stand-in cannot start: it was told to fail",
      exitsBefore: 0,
    });
    await vi.waitFor(() => expect(exits(run)).toHaveLength(1), wait);
    expect(run.events.some((event) => event.type === "turn-ended")).toBe(false);
  });

  test("a session/new that gets no answer in 30 seconds fails the turn, and the process ends", async () => {
    const clock = new TestClock();
    const run = await openWith(hooks, { startScript: "silent", clock });
    const failed = failure(run, "default");
    await vi.waitFor(() => expect(sent(run, "session/new")).toHaveLength(1), wait);
    expect(clock.pending).toBe(1);
    clock.advance(29_999);
    expect(clock.pending).toBe(1);
    clock.advance(1);
    expect(await failed).toBe(acpTexts.didNotAnswer(name));
    await vi.waitFor(() => expect(exits(run)).toHaveLength(1), wait);
  });

  test("a program that cannot be started fails the turn with the reason", async () => {
    const program = { command: install(onPath, "broken", "#!/bin/sh\necho 9.9.9\n"), args: [] };
    const run = await openWith(hooks, { program });
    rmSync(program.command);
    install(onPath, "broken", "#!/nonexistent-interpreter\n");
    expect(await failure(run, "default")).toContain("Cannot start the agent broken");
    await run.session.close();
  });

  test("a stop asked while the session opens sends no prompt, and the turn ends as interrupted", async () => {
    const run = await openWith(hooks, { startScript: "held-open" });
    const started = run.session.startTurn("default", []);
    await vi.waitFor(() => expect(sent(run, "session/new")).toHaveLength(1), wait);
    run.session.interrupt();
    writeFileSync(join(run.folder, "release"), "");
    await started;
    expect(await turnEnd(run)).toEqual({ type: "turn-ended", outcome: "interrupted" });
    expect(sent(run, "session/prompt")).toEqual([]);
    expect(sent(run, "session/cancel")).toEqual([]);
    await run.session.startTurn("default", []);
    await vi.waitFor(
      () => expect(run.events.filter((e) => e.type === "turn-ended")).toHaveLength(2),
      wait,
    );
    expect(sent(run, "session/prompt")).toHaveLength(1);
    expect(agentTexts(run)).toContain(closingText);
  });
});

describe("stopping a turn of Antigravity", () => {
  const hooks = antigravity;
  test("a deaf agent keeps the turn running, and a close ends its process group", async () => {
    const run = await openWith(hooks);
    await run.session.startTurn("deaf", []);
    await vi.waitFor(() => expect(agentTexts(run)).toHaveLength(1), wait);
    run.session.interrupt();
    await vi.waitFor(() => expect(sent(run, "session/cancel")).toHaveLength(1), wait);
    expect(run.events.some((event) => event.type === "turn-ended")).toBe(false);
    await run.session.close();
    expect(exits(run)).toHaveLength(1);
    expect(run.events.some((event) => event.type === "turn-ended")).toBe(false);
  });
});

test("Antigravity never runs cleanup after a listing close that times out", async () => {
  const clock = new TestClock();
  const adapter = acpAdapter(antigravity, {
    locate: () => acpStandIn({ listing: "close-timeout" }),
    clock,
    versions: acpVersions,
  });
  const result = adapter.listModels({
    clean: plainText,
    env: env(),
    signal: new AbortController().signal,
  });
  await vi.waitFor(() => expect(existsSync(join(home, "closing"))).toBe(true), wait);
  clock.advance(2000);
  await expect(result).rejects.toThrow(/could not list/);
  expect(existsSync(join(home, "cleanup-args"))).toBe(false);
});

test.each(["record", "bad-id"])(
  "Antigravity removes the listing session before any turn: %s",
  async (listing) => {
    const clock = new TestClock();
    const adapter = acpAdapter(antigravity, {
      locate: () => acpStandIn({ listing }),
      clock,
      versions: acpVersions,
    });
    const result = adapter.listModels({
      clean: plainText,
      env: env(),
      signal: new AbortController().signal,
    });
    const args = join(home, "cleanup-args");
    if (listing === "record") {
      expect(await result).toHaveLength(8);
      expect(readdirSync(join(home, ".acp-stand-in"))).toEqual([]);
      expect(JSON.parse(readFileSync(args, "utf8"))).toEqual([
        "conversations",
        "clean",
        "--yes",
        readFileSync(join(home, "closed"), "utf8"),
      ]);
    } else {
      await expect(result).rejects.toThrow(/could not list/);
      expect(existsSync(args)).toBe(false);
    }
  },
);

test("Antigravity lists, confirms and keeps the selected model and level across mode changes", async () => {
  const run = await openWith(antigravity, {
    program: acpStandIn(),
  });
  const models = await run.adapter.listModels({
    clean: plainText,
    env: env(),
    signal: new AbortController().signal,
  });
  expect(models).toHaveLength(8);
  expect(models[0]).toMatchObject({
    id: "gemini-4-neon",
    default: true,
    defaultThinkingLevel: "high",
  });
  expect(models[1]).toMatchObject({
    thinkingLevels: ["low", "medium", "high", "xhigh"].map((id) => ({ id })),
  });
  const prompt = async (text: string) => {
    const since = run.events.length;
    await run.session.startTurn(text, []);
    await turnEnd(run, since);
    return agentTexts(run).at(-1);
  };
  expect(await prompt("models")).toBe("gemini-4-neon high");
  expect(await run.session.setMode("auto")).toEqual({ outcome: "switched" });
  expect(await run.session.setModel("claude-sonnet-5-5", "xhigh")).toEqual({ outcome: "switched" });
  expect(await prompt("mode")).toBe("auto");
  expect(await run.session.setMode("accept-edits")).toEqual({ outcome: "switched" });
  expect(await prompt("models")).toBe("claude-sonnet-5-5 xhigh");
  expect(itemsOf(run, "agent").at(-1)).toMatchObject({ model: "Model claude-sonnet-5-5" });
  expect(
    sent(run, "session/set_config_option").map(
      (line) => JSON.parse(line.slice(14)).params.configId,
    ),
  ).toEqual(["mode", "model", "thought_level", "mode"]);
});

test("Antigravity stops on a model reply that changes the policy", async () => {
  const run = await openWith(antigravity, { startScript: "reply-policy" });
  await run.session.startTurn("models", []);
  await turnEnd(run);
  expect(await run.session.setModel("claude-sonnet-5-5", "high")).toMatchObject({
    outcome: "failed",
  });
  await run.session.startTurn("mode", []);
  expect(sent(run, "session/prompt")).toHaveLength(1);
});

describe("setting the mode of Antigravity", () => {
  const hooks = antigravity;
  test("the mode refused while opening is reported, the agent's text fails the turn, and after a close the switch fails", async () => {
    const run = await openWith(hooks, { startScript: "mode-refused" });
    expect(await failure(run, "default")).toBe("This agent refuses to change its mode.");
    expect(run.events.filter((event) => event.type === "mode-refused")).toEqual([
      { type: "mode-refused", mode: "full-access", text: "This agent refuses to change its mode." },
    ]);
    await run.session.close();
    expect(await run.session.setMode("full-access")).toMatchObject({ outcome: "failed" });
  });

  test("a model switch is refused with its text, and the operations that do nothing do not throw", async () => {
    const run = await openWith(acpTest);
    expect(await run.session.setModel(null, null)).toEqual({
      outcome: "refused",
      text: acpTexts.modelSwitch(acpTest.name),
    });
    await run.session.compact();
    run.session.steer("k", "text", []);
    run.session.answer("k", { kind: "approval", choice: "allow" });
    expect(run.events).toEqual([]);
  });
});

describe("the conversation of Antigravity", () => {
  const hooks = antigravity;
  const name = hooks.name;

  async function earlier(capabilities: readonly AcpStandInCapability[]) {
    const program = acpStandIn({ capabilities });
    const first = await openWith(hooks, { program });
    await first.session.startTurn("default", []);
    await turnEnd(first);
    await first.session.close();
    const reference = first.events.find((event) => event.type === "reference");
    return { program, reference: (reference as { reference: string }).reference };
  }

  test("a conversation is loaded when the agent cannot resume, and its replay is counted, not shown", async () => {
    const { program, reference } = await earlier(["load", "close"]);
    const run = await openWith(hooks, { program, reference });
    await run.session.startTurn("history", []);
    await turnEnd(run);
    expect(agentTexts(run)).toEqual(["Earlier turns in this session: 1."]);
    expect(sent(run, "session/load")).toHaveLength(1);
    expect(run.raw).toContain("(2 updates of a replayed conversation were left out)");
    expect(run.raw.join("\n")).not.toContain("Earlier reply");
    expect(run.drops).toEqual([]);
  });

  test("a session the agent does not know is reported as gone, and the turn fails", async () => {
    const run = await openWith(hooks, { reference: "stand-in-session-404" });
    expect(await failure(run, "history")).toBe(acpTexts.conversationGone(name));
    expect(run.events.filter((event) => event.type === "conversation-gone")).toHaveLength(1);
    expect(sent(run, "session/close")).toEqual([]);
  });

  test("a close waits at most 2 seconds for the answer to session/close", async () => {
    const clock = new TestClock();
    const run = await openWith(hooks, {
      program: acpStandIn({ capabilities: ["resume", "deaf-close"] }),
      clock,
    });
    await run.session.startTurn("default", []);
    await turnEnd(run);
    const closing = run.session.close();
    await vi.waitFor(() => expect(clock.pending).toBe(1), wait);
    clock.advance(1_999);
    expect(clock.pending).toBe(1);
    clock.advance(1);
    await closing;
    expect(exits(run)).toHaveLength(1);
  });
});

test.each(["resume"] as const)(
  "the isolation arguments and settings reach version, launch, new and %s",
  async (method) => {
    const versions: string[][] = [];
    const hooks: AcpHooks = {
      ...acpTest,
      untrusted: { args: ["--isolate"], settings: { projectConfig: false } },
      readVersion: async (run) => {
        versions.push([...run.args]);
        return readProgramVersion(run);
      },
    };
    const program = acpStandIn({ capabilities: [method, "close"] });
    let reference: string | undefined;
    for (const request of ["session/new", `session/${method}`]) {
      const run = await openWith(hooks, { program, trusted: false, reference });
      await run.session.startTurn("env", []);
      await turnEnd(run);
      expect(versions.at(-1)).toEqual([...program.args, "--isolate"]);
      expect(agentTexts(run)[0]).toContain("args: serve-acp --isolate\nprojectConfig: false");
      expect(sent(run, request)[0]).toContain('"projectConfig":false');
      expect(readdirSync(run.folder)).toEqual([]);
      expect(
        readdirSync(home, { recursive: true }).filter(
          (entry) => !String(entry).startsWith(".acp-stand-in"),
        ),
      ).toEqual([".local", ".local/bin"]);
      if (!reference) reference = run.events.find((e) => e.type === "reference")?.reference;
      expect(reference).toBeDefined();
      await run.session.close();
    }
  },
);

test("a switch while opening takes effect before the first prompt", async () => {
  const run = await openWith(antigravity, { startScript: "held-open" });
  const start = run.session.startTurn("mode", []);
  await vi.waitFor(() => expect(sent(run, "session/new")).toHaveLength(1), wait);
  const switchMode = run.session.setMode("auto");
  writeFileSync(join(run.folder, "release"), "");
  expect(await switchMode).toEqual({ outcome: "switched" });
  await start;
  await turnEnd(run);
  expect(agentTexts(run)).toEqual(["auto"]);
});

describe("client metadata", () => {
  test("generic ACP modules name no Copilot agent or vendor key", () => {
    const directory = new URL(".", import.meta.url);
    const files = readdirSync(directory).filter(
      (file) =>
        /^acp(?:-.*)?\.ts$/.test(file) &&
        !file.endsWith(".test.ts") &&
        !file.startsWith("acp-stand-in") &&
        file !== "acp-server-support.ts",
    );
    expect(files).toContain("acp.ts");
    for (const file of files)
      expect(readFileSync(new URL(file, directory), "utf8"), file).not.toMatch(/copilot/i);
  });

  test("only an object of at most 4 KiB of encoded JSON, multibyte text included, is accepted", () => {
    const text = "é".repeat(2044);
    const build = (x: string) => acpAdapter({ ...antigravity, clientMeta: { x } });
    expect(Buffer.byteLength(JSON.stringify({ x: text }))).toBe(4096);
    expect(() => build(text)).not.toThrow();
    expect(() => build(text + "x")).toThrow(/4 KiB/);
    for (const value of [null, 1, true, "text", [], { toJSON: () => [] }])
      expect(
        () => acpAdapter({ ...antigravity, clientMeta: value as AcpHooks["clientMeta"] }),
        JSON.stringify(value),
      ).toThrow();
  });
});

const conversation = (startScript?: string, hooks = conversationHooks) =>
  openWith(hooks, {
    startScript,
    program: acpStandIn({ capabilities: ["resume", "conversation", "image"] }),
  });

test("a mode switch waits for the entire running model switch", async () => {
  const run = await conversation("held-model");
  await run.session.startTurn("steer", []);
  await vi.waitFor(() => expect(agentTexts(run)).toContain("ready"), wait);
  const change = run.session.setModel("two", "high");
  const mode = run.session.setMode("ask");
  await vi.waitFor(() => expect(sent(run, "session/set_config_option")).toHaveLength(2), wait);
  writeFileSync(join(run.folder, "release"), "");
  expect(await Promise.all([change, mode])).toEqual([
    { outcome: "switched" },
    { outcome: "switched" },
  ]);
  expect(
    sent(run, "session/set_config_option").map((line) => JSON.parse(line.slice(14)).params.value),
  ).toEqual(["accept-edits", "two", "high", "default"]);
  run.session.interrupt();
  expect(await turnEnd(run)).toMatchObject({ outcome: "interrupted" });
});

test("an image needs process support, and neither images nor private stored paths go in the outbound log", async () => {
  const path = join(project, "private #%.png");
  writeFileSync(path, "picture");
  const image = { path, name: "photo", kind: "image", size: 7, mediaType: "image/png" } as const;
  const missing = await conversation("no-image");
  await expect(missing.session.startTurn("look", [image])).rejects.toThrow(/ACP test agent/);
  expect(missing.logs.filter((text) => text.includes("cannot take images"))).toHaveLength(1);
  expect(sent(missing, "session/prompt")).toHaveLength(0);
  expect(missing.adapter.capabilities.images).toBe(true);
  const run = await conversation();
  await run.session.startTurn("look", [image, { ...image, kind: "file", mediaType: null }]);
  await turnEnd(run);
  expect(agentTexts(run)[0]).toContain("image/png 7\nfile:");
  expect(agentTexts(run)[0]).toContain("private%20%23%25.png");
  expect(sent(run, "session/prompt").join("")).not.toMatch(/private|cGljdHVyZQ/);
  await expect(run.session.startTurn("/UnSaFe now", [])).rejects.toThrow(
    /Use the session's controls instead/,
  );
  expect(sent(run, "session/prompt")).toHaveLength(1);
});

test("command authority is process-local even without a public command list", async () => {
  const run = await conversation(undefined, { ...conversationHooks, commands: false });
  await run.session.compact();
  await turnEnd(run);
  expect(itemsOf(run, "compaction")).toHaveLength(1);
  expect(run.events.some((event) => event.type === "commands")).toBe(false);
  const other = await conversation("no-commands");
  await expect(other.session.compact()).rejects.toThrow(/ACP test agent/);
  expect(sent(other, "session/prompt")).toEqual([]);
});

test("a saturated link leaves unsent work untaken and bounds unresolved receipts after the original reply", async () => {
  const run = await conversation();
  await run.session.startTurn("steer", []);
  await vi.waitFor(() => expect(agentTexts(run)).toContain("ready"), wait);
  run.session.steer("blocked", "/UNSAFE", []);
  for (let i = 0; i < 21; i++) run.session.steer(String(i), "same", []);
  await vi.waitFor(() => expect(sent(run, "session/prompt")).toHaveLength(16), wait);
  expect(
    run.events.filter((event) => event.type === "message-pending").map((event) => event.key),
  ).toEqual(Array.from({ length: 15 }, (_, i) => String(i)));
  for (let i = 1; i <= 4; i++) writeFileSync(join(run.folder, "step-" + i), "");
  await vi.waitFor(() => expect(run.raw.join("")).toContain("stopReason"), wait);
  expect(turnEnds(run)).toHaveLength(0);
  run.clock.advance(30_000);
  expect(await turnEnd(run)).toMatchObject({ outcome: "failed" });
  expect(run.events.filter((event) => event.type === "message-taken")).toHaveLength(0);
  await vi.waitFor(() => expect(exits(run)).toHaveLength(1), wait);
});

describe("the ACP tools handover", () => {
  const url = "http://127.0.0.1:4567/mcp";
  const offer = (name: string, id = name) => ({ name, url: url + "/s/" + id });
  function grant(servers: AdapterTools["servers"] = []) {
    return {
      url,
      token: randomBytes(32).toString("base64url"),
      servers,
      preAllowed: ["show_message"],
      release: vi.fn(),
      confirmServers: vi.fn(),
    };
  }
  const program = acpStandIn({ capabilities: ["http", "resume", "close"] });

  async function inspect(
    run: Opened,
    method: string,
    tools?: AdapterTools,
    selected: AdapterTools["servers"] = [],
  ) {
    const since = run.events.length;
    await run.session.startTurn("mcp-servers", []);
    expect(await turnEnd(run, since)).toMatchObject({ outcome: "done" });
    const servers = tools
      ? [{ name: "whaleshark", url }, ...selected].map(({ name, url }) => ({
          name,
          url,
          type: "http",
          headers: [{ name: "Authorization", value: "Bearer " + tools.token }],
        }))
      : [];
    const digest = createHash("sha256").update(JSON.stringify(servers)).digest("hex");
    expect(JSON.parse(agentTexts(run).at(-1)!)).toEqual({
      method,
      names: servers.map((server) => server.name),
      count: servers.length,
      digest,
      toolArgs: !!tools,
    });
    expect(sent(run, method)).toHaveLength(1);
    if (tools) {
      expect(JSON.stringify([run.events, run.raw, run.logs, run.drops]).includes(tools.token)).toBe(
        false,
      );
      expect(sent(run, method)[0]!.match(/"value":"\[token\]"/gu)).toHaveLength(servers.length);
    }
  }

  test("a reply ending with a possible token prefix keeps its ordinary final letters", async () => {
    const tools = grant();
    tools.token = "k" + tools.token.slice(1);
    const run = await openWith(toolsHooks, { program, tools });
    await run.session.startTurn("check", []);
    await turnEnd(run);
    const reply = run.events.flatMap((e) =>
      e.type === "item-added" && e.content.kind === "agent"
        ? [e.content.text]
        : e.type === "text-appended"
          ? [e.text]
          : [],
    );
    expect(reply.join("")).toBe("ok");
  });

  test("Copilot receives no grant ahead of policy evidence on new or resume", async () => {
    const route = "resume";
    let reference: string | undefined;
    for (const method of ["new", route]) {
      const tools = grant([offer("docs")]);
      const run = await openWith(
        { ...copilot, tools: true, relayedServers: true },
        {
          tools,
          reference,
          program: acpStandIn({
            version: minimumOf(copilot),
            capabilities: [route, "http", "close"],
          }),
        },
      );
      await inspect(run, "session/" + method);
      expect(tools.confirmServers.mock.calls).toEqual([[[]]]);
      expect(tools.release).toHaveBeenCalledOnce();
      expect(itemsOf(run, "notice")).toHaveLength(1);
      reference ??= run.events.find((e) => e.type === "reference")!.reference;
      await run.session.close();
      expect(tools.release).toHaveBeenCalledOnce();
    }
  });

  test("new, resume and load use only their own grant for all turns", async () => {
    let reference: string | undefined;
    for (const method of ["new", "resume", "load"]) {
      const servers = Array.from({ length: 50 }, (_, i) =>
        offer("x".repeat(30) + String(i).padStart(2, "0")),
      );
      const tools = grant(servers);
      const run = await openWith(toolsHooks, {
        tools,
        reference,
        program:
          method === "load" ? acpStandIn({ capabilities: ["http", "load", "close"] }) : program,
      });
      await inspect(run, "session/" + method, tools, servers);
      reference ??= run.events.find((e) => e.type === "reference")?.reference;
      expect(reference).toBeDefined();
      await inspect(run, "session/" + method, tools, servers);
      expect(tools.confirmServers.mock.calls).toEqual([[servers.map((server) => server.name)]]);
      expect(tools.release).not.toHaveBeenCalled();
      await run.session.close();
      expect(tools.confirmServers).toHaveBeenLastCalledWith([]);
      expect(tools.release).toHaveBeenCalledOnce();
    }
  });

  test("only safe distinct relay names are confirmed, before the session request", async () => {
    const limit = offer("limit", "x".repeat(2048 - url.length - 3));
    const selected = [offer("first"), limit];
    const tools = grant([
      ...selected,
      offer("a_b"),
      offer("a-b"),
      offer("a_b", "different"),
      offer("conflict"),
      offer("x".repeat(33)),
      offer("1invalid"),
      offer("path", "../other"),
      { ...limit, name: "long", url: limit.url + "a" },
      { name: "foreign", url: "http://127.0.0.1:4568/mcp/s/name" },
    ]);
    const run = await openWith(
      { ...toolsHooks, serverAvailable: (name) => name !== "conflict" },
      { program, tools, startScript: "held-open" },
    );
    const started = inspect(run, "session/new", tools, selected);
    await vi.waitFor(() => expect(sent(run, "session/new")).toHaveLength(1), wait);
    expect(tools.confirmServers).toHaveBeenCalledWith(["first", "limit"]);
    writeFileSync(join(run.folder, "release"), "");
    await started;
    expect(itemsOf(run, "notice")).toHaveLength(1);
    expect(run.logs.filter((line) => line.includes("Some MCP servers"))).toHaveLength(1);
  });

  test("a grant to a host that is not loopback, or with a bad token, withdraws everything and reports once", async () => {
    for (const reason of ["non-loopback", "bad token"]) {
      const tools = grant([offer("good")]);
      if (reason === "non-loopback") tools.url = "http://example.invalid:1234/mcp";
      else tools.token += "x";
      const run = await openWith(toolsHooks, { tools, program });
      await run.session.startTurn("mcp-servers", []);
      await turnEnd(run);
      expect(JSON.parse(agentTexts(run)[0]!)).toMatchObject({ count: 0, toolArgs: true });
      expect(tools.confirmServers.mock.calls).toEqual([[[]]]);
      expect(tools.release).toHaveBeenCalledOnce();
      expect(itemsOf(run, "notice")).toHaveLength(1);
      expect(run.logs.filter((line) => line.includes("could not take"))).toHaveLength(1);
      expect(run.adapter.tools).toBe("http");
      expect(run.adapter.capabilities.relayedServers).toBe(true);
    }
  });

  test("a close while opening revokes a pending handover without a late prompt", async () => {
    const tools = grant([offer("one")]);
    const run = await openWith(toolsHooks, { tools, program, startScript: "held-open" });
    const started = failure(run, "mcp-servers");
    await vi.waitFor(() => expect(sent(run, "session/new")).toHaveLength(1), wait);
    void run.session.close();
    expect(tools.release).toHaveBeenCalledOnce();
    writeFileSync(join(run.folder, "release"), "");
    expect(await started).toBeUndefined();
    await run.session.close();
    expect(tools.release).toHaveBeenCalledOnce();
    expect(tools.confirmServers).toHaveBeenLastCalledWith([]);
    expect(sent(run, "session/prompt")).toHaveLength(0);
    expect(sent(run, "session/new")).toHaveLength(1);
  });

  test("invalid declarations are refused and relays require HTTP delivery", () => {
    const adapter = (extra: Partial<AcpHooks>) =>
      acpAdapter({ ...acpTest, ...extra }, { versions: acpVersions });
    expect(adapter({ relayedServers: true }).capabilities.relayedServers).toBe(false);
    for (const key of ["tools", "relayedServers", "mcpTool", "serverAvailable", "toolArgs"])
      expect(() => adapter({ [key]: 1 })).toThrow();
    expect(() => adapter({ toolArgs: ["é".repeat(2046)] })).not.toThrow();
    expect(() => adapter({ toolArgs: ["é".repeat(2046) + "a"] })).toThrow();
  });
});

describe("ACP authentication metadata", () => {
  const hooks = { ...antigravity, authMethod: "silent", authMeta: { headless: true } };
  test("only a fixed JSON object with a method and at most 1 KiB is accepted", () => {
    const x = "é".repeat(508);
    expect(() => acpAdapter({ ...hooks, authMeta: { x } })).not.toThrow();
    for (const authMeta of [
      { x: x + "a" },
      null,
      [],
      1,
      "value",
      { x: undefined },
      { x: NaN },
      { x: () => 1 },
      new Date(),
    ]) {
      expect(() => acpAdapter({ ...hooks, authMeta: authMeta as AcpHooks["authMeta"] })).toThrow();
    }
    for (const authMethod of [undefined, "", "x".repeat(1025)])
      expect(() => acpAdapter({ ...hooks, authMethod })).toThrow();
    expect(() => acpAdapter({ ...hooks, authMethod: "x".repeat(1024) })).not.toThrow();
  });
  test("the method and its metadata go only in the authentication request", async () => {
    const run = await openWith(hooks, { startScript: "auth-meta" });
    expect(await failure(run, "default")).toBeUndefined();
    const sent = run.raw.filter((l) => l.startsWith("to the agent: "));
    expect(sent[0]).not.toContain("headless");
    expect(sent[1]).toContain('"methodId":"silent","_meta":{"headless":true}');
  });
});
