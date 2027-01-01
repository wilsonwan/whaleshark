import { plainText } from "./clean-text.ts";
import { existsSync, readFileSync, watch, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vite-plus/test";
import { acpAdapter, requestMs, signInCheckMs, type AcpProgram } from "./acp.ts";
import { acpTexts } from "./acp-texts.ts";
import { agentMode, copilot } from "./copilot.ts";
import { AgentModels, listModelsMs } from "./agent-models.ts";
import { AgentProcess } from "./agent-process.ts";
import { grok } from "./grok.ts";
import { conversationHooks } from "./test-acp-hooks.ts";
import { TestClock } from "./test-sessions.ts";
import { acpStandIn, grokStandInVersion, type AcpStandInCapability } from "./test-setups.ts";
import {
  agentTexts,
  env,
  exits,
  failure,
  home,
  install,
  itemsOf,
  minimumOf,
  onPath,
  openWith,
  root,
  sent,
  turnEnd,
  turnEnds,
  useAcpFolders,
  wait,
  type Opened,
} from "./acp-test-support.ts";

useAcpFolders();

describe("GitHub Copilot CLI", () => {
  const program = (capabilities: AcpStandInCapability[] = ["resume", "close"]) =>
    acpStandIn({ version: minimumOf(copilot), capabilities });

  test("a conversation with a chosen model and the usual level opens again", async () => {
    const options = { program: program(["resume", "conversation", "close"]), model: "one" };
    const run = await openWith(copilot, options);
    await run.session.startTurn("first", []);
    await turnEnd(run);
    const { reference } = run.events.find((event) => event.type === "reference") ?? {};
    await run.session.close();
    const again = await openWith(copilot, { ...options, folder: run.folder, reference });
    await again.session.startTurn("second", []);
    expect(await turnEnd(again)).toMatchObject({ outcome: "done" });
    expect(await again.session.setModel?.("two", null)).toEqual({ outcome: "switched" });
  });

  const conversationOptions = () => ({
    program: program(["resume", "conversation", "close"]),
    modelDefaultsFile: join(root, "defaults", "session.json"),
  });

  test("Copilot confirms the tier with effort and permissions on start, refusal and resume", async () => {
    const options = {
      ...conversationOptions(),
      model: "two",
      thinkingLevel: "high",
      contextTier: "long_context",
    };
    const run = await openWith(copilot, options);
    await run.session.startTurn("models", []);
    await turnEnd(run);
    expect(agentTexts(run)).toEqual(["two high"]);
    expect(sent(run, "session/set_config_option").at(-1)).toContain(
      '"contextTier","value":"long_context"',
    );
    const reference = run.events.find((event) => event.type === "reference")?.reference;
    await run.session.close();
    const resumed = await openWith(copilot, { ...options, folder: run.folder, reference });
    await resumed.session.startTurn("models", []);
    await turnEnd(resumed);
    expect(sent(resumed, "session/set_config_option").join(" ")).toContain("contextTier");
    expect(agentTexts(resumed)).toEqual(["two high"]);
    const refused = await openWith(copilot, {
      ...conversationOptions(),
      startScript: "refuse-tier",
    });
    await refused.session.startTurn("models", []);
    await turnEnd(refused);
    expect(
      await refused.session.setModel("two", "high", undefined, undefined, "long_context"),
    ).toMatchObject({ outcome: "refused", text: expect.stringContaining("context window") });
    const since = refused.events.length;
    await refused.session.startTurn("models", []);
    await turnEnd(refused, since);
    expect(agentTexts(refused)).toEqual(["one low", "one low"]);
    const drift = await openWith(copilot, { ...options, startScript: "tier-policy" });
    await drift.session.startTurn("models", []);
    expect(await turnEnd(drift)).toMatchObject({
      type: "turn-ended",
      outcome: "failed",
      error: acpTexts.contextRefused,
    });
    expect(sent(drift, "session/set_config_option").join(" ")).toContain("contextTier");
    expect(sent(drift, "session/prompt")).toHaveLength(0);
  });
  test("custom models take their own live effort selector and default", async () => {
    const run = await openWith(copilot, {
      program: program(["conversation", "delete", "resume", "close"]),
    });
    writeFileSync(
      join(home, "models"),
      JSON.stringify({
        result: {
          models: [
            { id: "two", customModel: {} },
            { id: "four", customModel: {} },
          ],
        },
      }),
    );
    const models = await run.adapter.listModels({
      clean: plainText,
      env: env(),
      signal: new AbortController().signal,
    });
    expect(models[0]).toMatchObject({
      id: "two",
      defaultThinkingLevel: "medium",
      thinkingLevels: expect.arrayContaining([{ id: "high", name: expect.any(String) }]),
    });
    expect(models[1]).toMatchObject({ id: "four", defaultThinkingLevel: null, thinkingLevels: [] });
  });
  test("a resumed conversation can return to the original model and effort", async () => {
    const options = conversationOptions();
    const run = await openWith(copilot, options);
    await run.session.startTurn("models", []);
    await turnEnd(run);
    expect(agentTexts(run)).toEqual(["one low"]);
    expect(await run.session.setModel("three", "medium")).toEqual({ outcome: "switched" });
    const reference = run.events.find((event) => event.type === "reference")?.reference;
    expect(reference).toBeTruthy();
    await run.session.close();
    const again = await openWith(copilot, {
      ...options,
      folder: run.folder,
      reference,
      startScript: "priced",
      model: "three",
      thinkingLevel: "medium",
    });
    await again.session.startTurn("models", []);
    await turnEnd(again);
    expect(agentTexts(again)).toEqual(["three medium"]);
    expect(await again.session.setModel(null, null)).toEqual({ outcome: "switched" });
    const since = again.events.length;
    await again.session.startTurn("models", []);
    await turnEnd(again, since);
    expect(agentTexts(again)).toEqual(["three medium", "one low"]);
  });

  test("an unavailable saved default stops a resumed prompt", async () => {
    const options = conversationOptions();
    const run = await openWith(copilot, { ...options, startScript: "priced", model: "three" });
    await run.session.startTurn("models", []);
    await turnEnd(run);
    expect(agentTexts(run)).toEqual(["three low"]);
    const reference = run.events.find((event) => event.type === "reference")?.reference;
    expect(reference).toBeTruthy();
    await run.session.close();
    const again = await openWith(copilot, { ...options, reference });
    expect(await failure(again, "models")).toBe(acpTexts.modelRefused(copilot.name));
    expect(sent(again, "session/prompt")).toEqual([]);
  });

  test("blocked commands never reach a prompt or a steer, even without a listing", async () => {
    const run = await openWith(
      { ...copilot, steer: conversationHooks.steer },
      {
        program: program(["resume", "conversation"]),
        startScript: "no-commands",
      },
    );
    const blocked = (
      "allow-all yolo permissions model plan autopilot remote share session resume " +
      "continue new clear fork rewind undo rename mcp goal models sessions reset branch " +
      "export sandbox reset-allowed-tools add-dir cd cwd worktree move agent agents " +
      "subagents plugin skills extension extensions config settings collect-debug-logs " +
      "delegate exit quit restart"
    )
      .split(" ")
      .map((name) => " \t /" + name.toUpperCase() + "\nnow");
    for (const text of blocked)
      expect(await failure(run, text)).toBe(
        "Whaleshark sets this for GitHub Copilot CLI itself. Use the session's controls instead.",
      );
    expect(sent(run, "session/prompt")).toEqual([]);
    await run.session.startTurn("steer", []);
    await vi.waitFor(() => expect(agentTexts(run)).toContain("ready"), wait);
    for (let index = 0; index < blocked.length; index += 10) {
      for (const text of blocked.slice(index, index + 10)) run.session.steer(text, text, []);
      const key = String(index);
      run.session.steer(key, "refuse", []);
      await vi.waitFor(
        () => expect(run.events).toContainEqual({ type: "message-pending", key, pending: false }),
        wait,
      );
    }
    expect(
      sent(run, "session/prompt")
        .slice(1)
        .every((line) => line.includes("refuse")),
    ).toBe(true);
    expect(run.events.filter((e) => e.type === "message-taken")).toEqual([]);
    run.session.interrupt();
  });

  test("the simulated Copilot selectors include auto and preserve policy and context tier", async () => {
    const hooks = copilot;
    const options = { program: program(["conversation", "resume", "delete", "close", "image"]) };
    const run = await openWith(hooks, options);
    const models = await run.adapter.listModels({
      clean: plainText,
      env: env(),
      signal: new AbortController().signal,
    });
    expect(models.map((row) => row.id)).toEqual(["one", "two", "three", "four", "auto"]);
    expect(models[1]).toMatchObject({
      contextTiers: [
        { id: "default", tokens: 200000, extraCost: false },
        { id: "long_context", tokens: 936000, extraCost: true, priceNote: "2× input, 1.5× output" },
      ],
      retentionNote: "Kept for one day",
    });
    expect(models.at(-1)?.thinkingLevels).toMatchObject([
      { id: "low" },
      { id: "medium" },
      { id: "high" },
    ]);
    expect(existsSync(join(home, ".acp-stand-in"))).toBe(false);
    await run.session.startTurn("models", []);
    await turnEnd(run);
    expect(await run.session.setModel("auto", "high")).toEqual({ outcome: "switched" });
    const since = run.events.length;
    await run.session.startTurn("models", []);
    await turnEnd(run, since);
    expect(agentTexts(run)).toEqual(["one low", "auto high"]);
    expect(
      sent(run, "session/set_config_option").map(
        (line) => JSON.parse(line.slice(14)).params.configId,
      ),
    ).toEqual(["model", "reasoning_effort"]);
    const drift = await openWith(hooks, { ...options, startScript: "model-drift" });
    await drift.session.startTurn("models", []);
    await turnEnd(drift);
    expect(await drift.session.setModel("auto", "high")).toMatchObject({ outcome: "failed" });
    expect(sent(drift, "session/prompt")).toHaveLength(1);
  });

  test("the default version check reads the first version from the CLI banner", async () => {
    const adapter = acpAdapter(copilot, {
      locate: () => acpStandIn({ version: "GitHub Copilot CLI 1.0.100. 9.0.0" }),
    });
    expect(
      await adapter.check({
        clean: plainText,
        env: { HOME: home, PATH: onPath },
        signal: new AbortController().signal,
      }),
    ).toEqual({
      state: "outdated",
      version: "1.0.100",
      message: acpTexts.outdated(copilot.name, "1.0.100", "1.0.125"),
    });
  });

  test("without the statement the stand-in denies a command and answers for the person", async () => {
    const run = await openWith({ ...copilot, clientMeta: undefined }, { program: program() });
    for (const text of ["ask", "question"]) {
      const since = run.events.length;
      await run.session.startTurn(text, []);
      await turnEnd(run, since);
      expect(agentTexts(run).at(-1)).toBe("Permission denied. The user is unavailable.");
    }
    expect(run.raw.join("")).not.toMatch(/session\/request_permission|elicitation\/create/);
    expect(run.events.some((e) => e.type === "request")).toBe(false);
  });

  test("with the statement a command reaches the adapter and a form is for a person only", async () => {
    const run = await openWith(copilot, { program: program() });
    await run.session.startTurn("ask", []);
    const approval = () => run.events.find((e) => e.type === "request");
    await vi.waitFor(() => expect(approval()).toBeDefined(), wait);
    run.session.answer(approval()!.key, { kind: "approval", choice: "0" });
    await turnEnd(run);
    expect(agentTexts(run)).toEqual(["The permission was answered with allow_once."]);
    expect(run.raw.join("")).toContain("session/request_permission");
    await run.session.startTurn("question", []);
    await vi.waitFor(
      () =>
        expect(run.events.findLast((e) => e.type === "request")).toMatchObject({
          personOnly: true,
          details: { kind: "question" },
        }),
      wait,
    );
    expect(turnEnds(run)).toHaveLength(1);
    run.session.interrupt();
    await vi.waitFor(() => expect(turnEnds(run)).toHaveLength(2), wait);
    expect(agentTexts(run).at(-1)).toBe('{"action":"cancel"}');
  });

  test("an agent without a permission option cannot start work", async () => {
    const run = await openWith(copilot, {
      startScript: "no-config",
      program: program(["resume", "close"]),
    });
    expect(await failure(run, "ask")).toBe(acpTexts.modeUnavailable(copilot.name));
    expect(sent(run, "session/new")).toHaveLength(1);
    expect(run.events.some((e) => e.type === "reference")).toBe(false);
    expect(sent(run, "session/prompt")).toEqual([]);
    expect(run.raw.join("")).not.toContain('"outcome":"selected"');
  });

  test("permission option ids and values take 1 to 1024 letters, and the mapping must cover every mode", () => {
    for (const length of [0, 1, 1024, 1025]) {
      const value = "x".repeat(length);
      for (const permissionOption of [
        { id: value, values: { "full-access": "on", ask: "off", auto: "auto" } },
        { id: "permissions", values: { "full-access": "on", ask: "off", auto: value } },
      ]) {
        const make = () => acpAdapter({ ...copilot, permissionOption });
        if (length === 1 || length === 1024) expect(make).not.toThrow();
        else expect(make).toThrow("Invalid ACP permission option");
      }
    }
    expect(() =>
      acpAdapter({ ...copilot, permissionOption: { id: "allow_all", values: { ask: "off" } } }),
    ).toThrow("Invalid ACP permission option");
  });

  test.each([
    ["ask", "start-on"],
    ["auto", "modes-without-auto"],
    ["full-access", "autopilot-offered"],
  ] as const)("%s permission selection with %s", async (mode, startScript) => {
    const run = await openWith(copilot, { program: program(), startScript });
    expect(await run.session.setMode(mode)).toEqual({ outcome: "switched" });
    const refused = startScript === "modes-without-auto";
    const error = await failure(run, "mode");
    const changes = sent(run, "session/set_config_option").map(
      (line) => JSON.parse(line.slice(14)).params.value,
    );
    if (refused) {
      expect(error).toBe(acpTexts.modeUnavailable(copilot.name));
      expect(changes).toEqual([]);
      expect(sent(run, "session/prompt")).toEqual([]);
      expect(run.events.some((e) => e.type === "reference")).toBe(false);
    } else {
      expect(error).toBeUndefined();
      await turnEnd(run);
      expect(agentTexts(run)).toEqual([agentMode]);
      const initial = startScript === "start-on" ? "on" : "off";
      const required = mode === "auto" ? "auto" : mode === "full-access" ? "on" : "off";
      expect(changes).toEqual([
        ...(startScript === "autopilot-offered" ? [agentMode] : []),
        ...(initial === required ? [] : [required]),
      ]);
      expect(run.events.filter((e) => e.type === "reference")).toHaveLength(1);
    }
  });

  describe("full-access confirmation", () => {
    test("an unconfirmed switch is refused", async () => {
      const run = await openWith(copilot, { program: program(), startScript: "unconfirmed" });
      await run.session.setMode("full-access");
      const opening = failure(run, "mode");
      await vi.waitFor(() => {
        expect(sent(run, "session/set_config_option")).toHaveLength(1);
        expect(run.clock.pending).toBe(1);
      }, wait);
      run.clock.advance(requestMs);
      const error = await opening;
      expect(sent(run, "session/set_config_option")).toEqual([
        expect.stringContaining('"value":"on"'),
      ]);
      expect(error).toBe(acpTexts.modeUnavailable(copilot.name));
      expect(sent(run, "session/prompt")).toEqual([]);
    });
  });

  test("the ask permission off is restored after the agent widens it to on", async () => {
    const run = await openWith(copilot, { program: program() });
    await run.session.setMode("ask");
    await run.session.startTurn("policy-change on", []);
    await turnEnd(run);
    const since = run.events.length;
    await run.session.startTurn("mode", []);
    await turnEnd(run, since);
    expect(
      sent(run, "session/set_config_option").map((line) => JSON.parse(line.slice(14)).params.value),
    ).toEqual(["off"]);
    expect(itemsOf(run, "notice")).toHaveLength(1);
    expect(agentTexts(run)).toEqual([agentMode]);
  });

  test("Copilot cannot extend the opening deadline by asking for folder trust", async () => {
    const run = await openWith(copilot, { program: program(), startScript: "trust-ask" });
    const failed = failure(run, "copilot-ask");
    await vi.waitFor(
      () =>
        expect(run.events.find((e) => e.type === "request")).toMatchObject({
          details: { title: "Trust this folder?" },
        }),
      wait,
    );
    run.clock.advance(30_000);
    expect(await failed).toBe(acpTexts.didNotAnswer(copilot.name));
    await vi.waitFor(() => expect(exits(run)).toHaveLength(1), wait);
    expect(sent(run, "session/prompt")).toEqual([]);
    expect(run.raw.join("")).not.toContain('"outcome":"selected"');
  });

  test("a message sent while an agent that failed to open closes is left for the next agent", async () => {
    const run = await openWith(copilot, { program: program(), startScript: "trust-ask" });
    const failed = failure(run, "copilot-ask");
    await vi.waitFor(
      () => expect(run.events.some((event) => event.type === "request")).toBe(true),
      wait,
    );
    run.clock.advance(30_000);
    expect(await failed).toBe(acpTexts.didNotAnswer(copilot.name));
    expect(exits(run)).toEqual([]);
    await run.session.startTurn("again", []);
    await vi.waitFor(() => expect(exits(run)).toHaveLength(1), wait);
    expect(sent(run, "session/prompt")).toEqual([]);
  });

  test("Copilot closes if it refuses restoration from autopilot", async () => {
    const run = await openWith(copilot, { program: program(), startScript: "mode-refused" });
    await run.session.startTurn("mode-self autopilot", []);
    expect(await turnEnd(run)).toMatchObject({ outcome: "failed" });
    await vi.waitFor(() => expect(exits(run)).toHaveLength(1), wait);
    expect(run.raw.join("")).not.toContain('"outcome":"selected"');
  });

  test("an untrusted resume is refused before running even the version check", async () => {
    const marker = join(root, "ran");
    const command = install(onPath, "copilot", "#!/bin/sh\ntouch " + marker + "\n");
    await expect(
      openWith(copilot, { program: { command, args: [] }, trusted: false, reference: "saved" }),
    ).rejects.toThrow(acpTexts.untrusted(copilot.name));
    expect(existsSync(marker)).toBe(false);
  });
});

describe("Grok Build", () => {
  const program = (capabilities: AcpStandInCapability[] = ["resume", "close"]) =>
    acpStandIn({ version: grokStandInVersion, capabilities });
  const open = (startScript?: string, reference?: string, capabilities?: AcpStandInCapability[]) =>
    openWith(grok, { program: program(capabilities), startScript, reference });
  const sent = (run: Opened) =>
    run.raw
      .filter((line) => line.startsWith("to the agent: "))
      .map((line) => (JSON.parse(line.slice(14)) as { method: string }).method);
  const refusals = (run: Opened) => run.raw.filter((line) => line.includes('"refusal"'));
  async function waitForMethod(run: Opened, method: string, result: Promise<unknown>) {
    let finished = false;
    void result.then(() => {
      finished = true;
    });
    await vi.waitUntil(() => finished || sent(run).includes(method), wait);
    expect(sent(run)).toContain(method);
  }
  test.each([
    [
      "before its first answer",
      {
        command: "/bin/bash",
        args: ["-c", `[ "$1" = --version ] && echo '${grokStandInVersion}' || exit 3`, "grok"],
      },
      undefined,
    ],
    ["while the session opens", program(), "start-eof"],
  ])("a program that ends %s did not start", async (_, ending, startScript) => {
    const run = await openWith(grok, { program: ending, startScript });
    expect(await failure(run, "never")).toBe("Grok Build did not start.");
    expect(sent(run)).not.toContain("session/prompt");
  });
  test("an automatic start allows a person to answer trust before the reply", async () => {
    const run = await open("start-auto-trust");
    const result = failure(run, "mode");
    const request = await vi.waitUntil(() => run.events.find((e) => e.type === "request"), wait);
    expect(sent(run)).toEqual(["initialize", "session/new"]);
    run.session.answer(request.key, { kind: "approval", choice: "0" });
    expect(await result).toBeUndefined();
    await turnEnd(run);
    expect(agentTexts(run)).toEqual(["default"]);
  });
  test("new and replacement processes receive distinct fresh callback registrations", async () => {
    const writes = vi.spyOn(AgentProcess.prototype, "write");
    try {
      const run = await open(undefined, undefined, ["resume"]);
      await run.session.startTurn("mode", []);
      await turnEnd(run);
      expect(await run.session.setMode("full-access")).toEqual({ outcome: "switched" });
      await run.session.close();
      const ids = writes.mock.calls.flatMap(([text]) => {
        const message = JSON.parse(text) as {
          params?: { _meta?: { "x.ai/hooks"?: { SessionStart: { hookCallbackIds: string[] }[] } } };
        };
        return (
          message.params?._meta?.["x.ai/hooks"]?.SessionStart.flatMap(
            (start) => start.hookCallbackIds,
          ) ?? []
        );
      });
      expect(ids.length).toBe(2);
      expect(ids.every((id) => /^[a-f0-9]{48}$/u.test(id))).toBe(true);
      expect(new Set(ids).size).toBe(2);
    } finally {
      writes.mockRestore();
    }
  });
  test("ask at open requires a confirmed switch to default before the prompt", async () => {
    const run = await open("start-ask-switch");
    expect(await failure(run, "mode")).toBeUndefined();
    await turnEnd(run);
    expect(sent(run)).toEqual(["initialize", "session/new", "session/set_mode", "session/prompt"]);
  });
  test("a correction gets only the remaining opening time", async () => {
    const run = await open("start-plan-budget");
    const result = failure(run, "mode");
    await waitForMethod(run, "session/new", result);
    run.clock.advance(20000);
    writeFileSync(join(run.folder, "release-start"), "");
    await waitForMethod(run, "session/set_mode", result);
    run.clock.advance(10001);
    await vi.waitFor(() => expect(refusals(run)).toHaveLength(1), wait);
    expect(await result).toContain("could not confirm");
    expect(sent(run)).not.toContain("session/prompt");
  });
  test.each(["separate", "model first", "permissions first"])(
    "keeps the selected model across a permission change (%s)",
    async (when) => {
      const run = await openWith(grok, {
        program: program(["resume", "close", "conversation"]),
        model: "two",
        thinkingLevel: "high",
      });
      await run.session.startTurn("models", []);
      await turnEnd(run);
      const select = () => run.session.setModel("three", "medium");
      const replace = () => run.session.setMode("full-access");
      const switched = { outcome: "switched" };
      if (when === "separate") {
        expect(await select()).toEqual(switched);
        expect(await run.session.setModel("missing", null)).toMatchObject({ outcome: "refused" });
        expect(await replace()).toEqual(switched);
      } else {
        const changes = when === "model first" ? [select(), replace()] : [replace(), select()];
        expect(await Promise.all(changes)).toEqual([switched, switched]);
      }
      const since = run.events.length;
      await run.session.startTurn("models", []);
      await turnEnd(run, since);
      expect(agentTexts(run)).toEqual(["two high", "three medium"]);
    },
  );

  test("replacement waits for process exit and exposes only the final close", async () => {
    const run = await open("start-hold-exit");
    await run.session.startTurn("mode", []);
    await turnEnd(run);
    expect(run.session.closing).toBe(false);
    expect(await run.session.setMode("auto")).toEqual({ outcome: "switched" });
    expect(sent(run)).toEqual(["initialize", "session/new", "session/prompt"]);
    writeFileSync(join(run.folder, "stand-in-script"), "start-default-new");
    const change = run.session.setMode("full-access");
    try {
      await vi.waitFor(() => expect(existsSync(join(run.folder, "closing"))).toBe(true), wait);
      expect(run.session.closing).toBe(false);
      expect(sent(run)).toEqual(["initialize", "session/new", "session/prompt", "session/close"]);
      expect(run.events.filter((event) => event.type === "exited")).toHaveLength(0);
      expect(await run.session.setMode("auto")).toMatchObject({ outcome: "failed" });
    } finally {
      writeFileSync(join(run.folder, "release"), "");
    }
    expect(await change).toMatchObject({
      outcome: "failed",
      text: expect.stringContaining("reported default"),
    });
    expect(run.session.closing).toBe(true);
    expect(run.logs.filter((line) => line.includes("ended with"))).toHaveLength(2);
    expect(run.events.filter((event) => event.type === "exited")).toHaveLength(1);
    expect(await run.session.setMode("auto")).toMatchObject({ outcome: "failed" });
    await run.session.startTurn("never", []);
    await run.session.close();
    expect(sent(run).filter((m) => m === "session/prompt")).toHaveLength(1);
    expect(run.events.filter((event) => event.type === "exited")).toHaveLength(1);
  });
  test("a follow-up waits for the replacement's matching start", async () => {
    const run = await open();
    await run.session.startTurn("mode", []);
    await turnEnd(run);
    const since = run.events.length;
    writeFileSync(join(run.folder, "stand-in-script"), "start-late");
    const changing = run.session.setMode("full-access");
    await waitForMethod(run, "session/resume", changing);
    expect(run.session.closing).toBe(false);
    expect(await run.session.setMode("full-access")).toMatchObject({ outcome: "failed" });
    const turn = run.session.startTurn("env", []);
    expect(sent(run).filter((m) => m === "session/prompt")).toHaveLength(1);
    writeFileSync(join(run.folder, "release"), "");
    expect(await changing).toEqual({ outcome: "switched" });
    expect(run.session.closing).toBe(false);
    await turn;
    await turnEnd(run, since);
    expect(agentTexts(run).join("")).toContain("agent --always-approve --no-leader stdio");
    expect(run.events.filter((event) => event.type === "exited")).toHaveLength(0);
    await run.session.close();
    expect(run.session.closing).toBe(true);
    expect(run.events.filter((event) => event.type === "exited")).toHaveLength(1);
  });
  test("pricing errors show the detailed message, bounded and without controls, and no limit stop or gap request", async () => {
    const run = await open();
    await run.session.startTurn("grok-pricing long", []);
    expect(await turnEnd(run)).toEqual({
      type: "turn-ended",
      outcome: "failed",
      error: "a b" + "x".repeat(1996) + "…",
    });
    const pricing = run.events.length;
    await run.session.startTurn("grok-pricing", []);
    expect(await turnEnd(run, pricing)).toEqual({
      type: "turn-ended",
      outcome: "failed",
      error: "This model is not included in your weekly usage. Buy credits or switch models.",
    });
    const since = run.events.length;
    await run.session.startTurn("grok-usage throttled", []);
    expect(await turnEnd(run, since)).toEqual({
      type: "turn-ended",
      outcome: "failed",
      error: "Quota exceeded",
    });
    expect(sent(run)).toEqual([
      "initialize",
      "session/new",
      "session/prompt",
      "session/prompt",
      "session/prompt",
    ]);
  });
  test("the version is read from the Grok banner, and an old one fails the open", async () => {
    let current: AcpProgram | undefined = program();
    const adapter = acpAdapter(grok, { locate: () => current });
    const check = () =>
      adapter.check({ clean: plainText, env: env(), signal: new AbortController().signal });
    expect(await check()).toEqual({ state: "ready", version: "2.0.13" });
    current = acpStandIn({ version: "grok 2.0.21 (87734434fd21, public 1.0.112) [unified]" });
    expect(await check()).toEqual({ state: "ready", version: "2.0.21" });
    current = acpStandIn({ version: "grok 2.0.12 (abc123, public 1.0.110)" });
    expect(await check()).toEqual({
      state: "outdated",
      version: "2.0.12",
      message: acpTexts.outdated(grok.name, "2.0.12", "2.0.13"),
    });
    await expect(openWith(grok, { program: current })).rejects.toThrow(
      acpTexts.tooOld(grok.name, "2.0.12", "2.0.13"),
    );
  });

  test("only a person can answer forms at opening and during a turn", async () => {
    const run = await open("start-question");
    const started = failure(run, "question");
    for (const n of [0, 1]) {
      const pending = () => run.events.filter((e) => e.type === "request")[n];
      await vi.waitFor(
        () => expect(pending()).toMatchObject({ personOnly: true, details: { kind: "question" } }),
        wait,
      );
      if (n === 0) expect(sent(run)).not.toContain("session/prompt");
      run.session.answer(pending()!.key, {
        kind: "question",
        answers: null,
      });
    }
    expect(await started).toBeUndefined();
    await turnEnd(run);
    expect(run.raw.join("")).not.toContain("personOnly");
  }, 30000);

  test("a prompt cannot toggle the permission policy", async () => {
    const run = await open();
    for (const command of ["always-approve", "auto", "yolo", "permissions", "permission-mode"])
      expect(await failure(run, "/" + command + " on")).toBe(acpTexts.hidden(grok.name));
    expect(sent(run)).toEqual(["initialize", "session/new"]);
  });
  async function savedReference() {
    const seed = await open();
    await seed.session.startTurn("mode", []);
    await turnEnd(seed);
    const reference = seed.events.find((e) => e.type === "reference")?.reference;
    expect(reference).toBeTruthy();
    await seed.session.close();
    return reference;
  }

  test("resume checks the full-access start policy", async () => {
    const reference = await savedReference();
    for (const policy of ["auto", "bypassPermissions"]) {
      const run = await open("start-" + policy, reference, ["resume"]);
      await run.session.setMode("full-access");
      const outcome = await failure(run, "mode");
      const admitted = policy !== "auto";
      if (admitted) {
        expect(outcome).toBeUndefined();
        await turnEnd(run);
      } else expect(outcome).toBe(acpTexts.unconfirmed(grok.name, "full-access", policy));
      expect(sent(run)).toEqual([
        "initialize",
        "session/resume",
        ...(admitted ? ["session/prompt"] : []),
      ]);
      await run.session.close();
    }
  });

  test("load restores unsolicited plan mode", async () => {
    const run = await open(undefined, await savedReference(), ["load"]);
    await run.session.startTurn("report-plan", []);
    expect(await turnEnd(run)).toMatchObject({ outcome: "done" });
    expect(sent(run)).toEqual(["initialize", "session/load", "session/prompt", "session/set_mode"]);
    expect(run.events).toContainEqual(
      expect.objectContaining({
        type: "item-added",
        content: { kind: "notice", text: acpTexts.modeChanged(grok.name) },
      }),
    );
  });

  test("resume requires the matching start, in either order", async () => {
    const reference = await savedReference();
    const attempt = (script: string) => open(script, reference, ["resume", "load", "close"]);
    const accepted = await attempt("start-auto-after");
    expect(await failure(accepted, "env")).toBeUndefined();
    await turnEnd(accepted);
    expect(sent(accepted)).toEqual(["initialize", "session/resume", "session/prompt"]);
    expect(agentTexts(accepted).join("")).toContain("args: agent --no-leader stdio");
    expect(agentTexts(accepted).join("")).not.toContain("Earlier");
    expect(accepted.raw.join("")).not.toMatch(/[a-f0-9]{48}|github.com\/copilot/u);
    expect(accepted.raw.join("")).toContain('"hookCallbackIds":["[private]"]');
    expect(accepted.raw.join("")).toContain('"yoloMode":false');
    expect(accepted.raw.join("")).toContain('"autoMode":false');
    await accepted.session.close();
    for (const script of ["callback", "late"]) {
      const run = await attempt("start-" + script);
      const result = failure(run, "never");
      if (script === "late") {
        await vi.waitFor(() => expect(sent(run)).toContain("session/resume"), wait);
        run.clock.jump(30001);
        writeFileSync(join(run.folder, "release"), "");
      }
      expect(await result, script).toMatch(/could not confirm auto/u);
      await run.session.close();
      expect(sent(run), script).toEqual(["initialize", "session/resume"]);
      expect(run.events.some((e) => e.type === "conversation-gone")).toBe(false);
    }
  });
});

describe("whether anyone is signed in", () => {
  const check = (hooks: typeof grok, located: AcpProgram, clock = new TestClock()) =>
    acpAdapter(hooks, { locate: () => located, clock }).check({
      clean: plainText,
      env: env(),
      signal: new AbortController().signal,
    });
  const grokSaying = (reply: object | null) => ({
    command: process.execPath,
    args: [
      "-e",
      `if (process.argv.includes("--version")) console.log(${JSON.stringify(minimumOf(grok))});
       else process.stdin.on("data", (data) => {
         const { id } = JSON.parse(String(data).split("\\n")[0]);
         const result = ${JSON.stringify(reply)};
         if (result) console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
       });`,
      "--",
    ],
  });
  const initialized = (method: string | null, listed = "cached_token") => ({
    protocolVersion: 1,
    agentCapabilities: {},
    authMethods: [{ id: listed, name: "Stored" }],
    _meta: { defaultAuthMethodId: method },
  });

  test("Copilot is asked for its status", async () => {
    const version = minimumOf(copilot);
    expect(await check(copilot, acpStandIn({ version }))).toEqual({ state: "ready", version });
    expect(await check(copilot, acpStandIn({ version, signInExit: 1 }))).toEqual({
      state: "signed-out",
      version,
      message: acpTexts.signedOut(copilot.name),
    });
  });

  test("Grok says it when it starts", async () => {
    const version = minimumOf(grok);
    expect(await check(grok, grokSaying(initialized("cached_token")))).toEqual({
      state: "ready",
      version,
    });
    expect(await check(grok, grokSaying(initialized(null)))).toMatchObject({
      state: "signed-out",
      message: acpTexts.signedOut(grok.name),
    });
  });

  test("Grok is ready with an API key only when it says that it uses one", async () => {
    const version = minimumOf(grok);
    expect(await check(grok, grokSaying(initialized("xai.api_key", "xai.api_key")))).toEqual({
      state: "ready",
      version,
      message: "Uses an API key.",
    });
    for (const reply of [initialized("xai.api_key"), initialized(null, "xai.api_key")])
      expect(await check(grok, grokSaying(reply))).toMatchObject({ state: "signed-out" });
  });

  test("a program that does not say it in time is ready, with the sign-in unknown", async () => {
    const clock = new TestClock();
    const result = check(grok, grokSaying(null), clock);
    await vi.waitFor(() => expect(clock.pending).toBeGreaterThan(1), wait);
    clock.advance(signInCheckMs);
    expect(await result).toEqual({
      state: "ready",
      version: minimumOf(grok),
      signInUnknown: true,
    });
  });
});

describe.each([copilot, grok])("$name sessionless model selection", (hooks) => {
  const program = (listing?: string) =>
    acpStandIn({
      version: minimumOf(hooks),
      capabilities: ["resume", "close", "conversation"],
      listing,
    });
  const list = (signal = new AbortController().signal, listing?: string) =>
    acpAdapter(hooks, { locate: () => program(listing) }).listModels({
      clean: plainText,
      env: env(),
      signal,
    });
  const failureText = "The agent could not list its models.";
  test("only session selectors can confirm a choice or restore a refused pair", async () => {
    const run = await openWith(hooks, { program: program(), model: "two", thinkingLevel: "high" });
    await run.session.startTurn("models", []);
    await turnEnd(run);
    expect(agentTexts(run)).toEqual(["two high"]);
    expect(await run.session.setModel("three", "medium")).toEqual({ outcome: "switched" });
    expect(await run.session.setModel("missing", null)).toMatchObject({
      outcome: "refused",
      unlisted: true,
    });
    const level = await run.session.setModel("two", "minimal");
    expect(level).toMatchObject({ outcome: "refused" });
    expect(level).not.toHaveProperty("unlisted");
    expect(
      sent(run, "session/set_config_option").map((line) => JSON.parse(line.slice(14)).params.value),
    ).toEqual(["two", "high", "three", "medium", "two", "three", "medium"]);
    const since = run.events.length;
    await run.session.startTurn("models", []);
    await turnEnd(run, since);
    expect(agentTexts(run)).toEqual(["two high", "three medium"]);
    expect(await run.session.setModel(null, null)).toEqual({ outcome: "switched" });
  });
  test.each(hooks === copilot ? ["model-permission-reply"] : ["start-plan"])(
    "the opening policy still gates a chosen model with %s",
    async (startScript) => {
      const run = await openWith(hooks, {
        program: program(),
        model: "two",
        thinkingLevel: "high",
        startScript,
      });
      await failure(run, "models");
      expect(run.raw.join("")).toContain(
        hooks === copilot ? '"currentValue":"on"' : '"refusal":"mode-other"',
      );
      expect(sent(run, "session/prompt")).toEqual([]);
    },
  );
  test("missing or old programs and bad replies fail without a session", async () => {
    for (const located of [undefined, acpStandIn({ version: "0.0.1" })]) {
      await expect(
        acpAdapter(hooks, { locate: () => located }).listModels({
          clean: plainText,
          env: env(),
          signal: new AbortController().signal,
        }),
      ).rejects.toThrow(failureText);
    }
    const cases =
      hooks === copilot
        ? [
            { mode: "signed-out", result: { models: [{ id: "private" }] } },
            { stdout: 262145, result: { models: [{ id: "private" }] } },
          ]
        : [{ availableModels: "private" }, { availableModels: [{ modelId: "bad id" }] }];
    for (const value of cases) {
      writeFileSync(join(home, "models"), JSON.stringify(value));
      await expect(list()).rejects.toThrow(failureText);
    }
    if (hooks === grok) {
      writeFileSync(
        join(home, "models"),
        JSON.stringify({ availableModels: [{ modelId: "private" }] }),
      );
      await expect(list(undefined, "oversize")).rejects.toThrow(failureText);
    }
    expect(existsSync(join(home, ".acp-stand-in"))).toBe(false);
  });
  function expectGroupGone() {
    const { pid } = JSON.parse(readFileSync(join(home, "model-reads"), "utf8")) as { pid: number };
    expect(() => process.kill(-pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
  }

  test("the deadline while waiting for the list ends the process group", async () => {
    writeFileSync(join(home, "models"), JSON.stringify({ mode: "hold" }));
    const reads = join(home, "model-reads");
    writeFileSync(reads, "");
    const ready = new Promise<void>((resolve) => {
      const watcher = watch(reads, () => {
        watcher.close();
        resolve();
      });
    });
    const clock = new TestClock();
    const models = new AgentModels({
      clock,
      environment: async () => env(),
      check: async () => ({ state: "ready", version: minimumOf(hooks) }),
      log: () => {},
    });
    const adapter = acpAdapter(hooks, { locate: () => program("hold") });
    const listing = vi.spyOn(adapter, "listModels");
    const result = models.list(adapter);
    await ready;
    clock.advance(listModelsMs);
    await expect(result).rejects.toMatchObject({ code: "timed_out" });
    await expect(listing.mock.results[0]?.value).rejects.toThrow(failureText);
    expectGroupGone();
  });
});

test("Grok uses the defaults from this initialization only when resetting a choice", async () => {
  const program = acpStandIn({
    version: grokStandInVersion,
    capabilities: ["resume", "conversation", "close"],
  });
  writeFileSync(
    join(home, "models"),
    JSON.stringify({
      currentModelId: "two",
      availableModels: [
        {
          modelId: "two",
          _meta: {
            supportsReasoningEffort: true,
            reasoningEfforts: [{ value: "high", label: "High", default: true }],
          },
        },
      ],
    }),
  );
  const run = await openWith(grok, { program });
  await run.session.startTurn("models", []);
  await turnEnd(run);
  expect(agentTexts(run)).toEqual(["one low"]);
  expect(sent(run, "session/set_config_option")).toEqual([]);
  expect(await run.session.setModel(null, null)).toEqual({ outcome: "switched" });
  const since = run.events.length;
  await run.session.startTurn("models", []);
  await turnEnd(run, since);
  expect(agentTexts(run)).toEqual(["one low", "two high"]);
});

test.each(["model-mode-update"])("Grok rejects policy drift on %s", async (startScript) => {
  const run = await openWith(grok, {
    program: acpStandIn({ version: grokStandInVersion }),
    startScript,
  });
  await run.session.startTurn("models", []);
  await turnEnd(run);
  expect(await run.session.setModel("two", "high")).toMatchObject({ outcome: "failed" });
  expect(sent(run, "session/set_config_option")).toHaveLength(1);
});
