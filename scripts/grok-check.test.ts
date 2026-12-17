import { Interface } from "node:readline/promises";
import { grok } from "../apps/server/src/grok.ts";
import { runApprovalChecks } from "./acp-approvals-check.ts";
import { CheckView, defaultTiming } from "./claude-code-check.ts";
import type { AcpLogged } from "./acp-check.ts";
import { readFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, onTestFinished, vi } from "vite-plus/test";
import { acpStandInPath, grokStandInVersion } from "../apps/server/src/test-setups.ts";
import { runAcpCheck, checkedAgents } from "./acp-check.ts";
import { grokReport, grokFailure } from "./grok-check.ts";

test.each([
  [false, "default"],
  [false, "usage"],
  [true, "new-auto"],
  [true, "later-failure"],
] as const)(
  "the Grok Build check uses only the isolated stand-in, approvals %s, %s",
  async (approvals, script) => {
    const usage = script === "usage";
    const capabilities = usage
      ? "resume,close,usage"
      : `${approvals ? "load" : "resume"},close,check,${script}`;
    const home = await mkdtemp(join(tmpdir(), "g-"));
    onTestFinished(() => rm(home, { recursive: true, force: true }));
    const bin = join(home, "bin");
    await mkdir(bin);
    const executable = (name: string, script: string) =>
      writeFile(join(bin, name), "#!/bin/sh\n" + script + "\n", { mode: 0o700 });
    await executable("shell", 'exec /bin/sh -c "$3"');
    await executable("env", 'exec /usr/bin/env -i HOME="$HOME" PATH="$PATH" /usr/bin/env "$@"');
    await executable(
      "grok",
      `echo "$*" >> "$HOME/commands"
if [ "$*" = "usage --json" ]; then echo '{"period":"weekly","usedPercent":20}'; exit 0; fi
if [ "$*" = "whoami --format json" ]; then echo '{"isAuthenticated":true,"userInfo":{"email":"test@example.org"}}'; exit 0; fi
${script === "later-failure" ? "export STAND_IN_LATER_FAILURE=1" : ""}
exec "${process.execPath}" --disable-sigusr1 "${acpStandInPath}" "${grokStandInVersion}" 0 ${capabilities} "$@"`,
    );
    expect(checkedAgents.grok.configFiles).toEqual([]);
    const lines: string[] = [];
    if (usage) {
      const question = vi.spyOn(Interface.prototype, "question").mockResolvedValue("yes");
      onTestFinished(() => question.mockRestore());
    }
    const exit = await runAcpCheck({
      agent: "grok",
      approvals,
      usage,
      env: {
        ...(script === "default" && { CHECK_MODEL: "test-model" }),
        HOME: home,
        PATH: bin,
        SHELL: join(bin, "shell"),
        TMPDIR: home,
      },
      root: home,
      out: (l) => lines.push(l),
      answer: async ({ details }) => {
        if (details.kind !== "approval") throw new Error("unexpected question");
        const allow = script === "later-failure" || !details.title.includes("denied");
        return { kind: "approval", choice: details.choices.find((c) => c.allows === allow)!.id };
      },
    });
    const report = lines.join("\n");
    const commands = (await readFile(join(home, "commands"), "utf8")).trim().split("\n");
    if (script === "later-failure") {
      expect(exit, report).toBe(1);
      expect(report).toContain("pass  approval");
      expect(report).toContain("FAIL  denial");
      expect(report).toContain("FAIL  approve command");
      expect(report).not.toContain("Running deny command");
      expect(report).not.toContain("unverified  denial");
      expect(report).toContain("unverified  deny command");
      return;
    }
    if (usage) {
      expect(exit, report).toBe(0);
      expect(commands.filter((command) => command !== "--version")).toEqual([
        "usage --json",
        "whoami --format json",
        "agent --always-approve --no-leader stdio",
      ]);
      expect(report).toContain("pass  Session and model reports");
      expect(report).not.toContain("Skipped the plan read");
      expect(report).not.toMatch(
        /private-request|private-prompt|jsonrpc|Prompt token counts|stand-in-session|[a-f0-9]{48}|option-[a-z]|@example/u,
      );
      expect(lines.every((l) => l.length <= 600)).toBe(true);
      return;
    }
    expect(exit, report).toBe(0);
    expect(report).toContain("note  Saved automatic policies:");
    expect(report).toContain(
      approvals ? "not checked  session/resume: not tried" : "not checked  session/load: not tried",
    );
    if (script === "default") {
      expect(lines[0]).toContain("test-model");
      expect(report).toContain("pass  starting model and thinking level");
      expect(report).not.toContain("CHECK_MODEL is not applicable");
      expect(commands.filter((c) => c.startsWith("agent "))).toEqual([
        ...Array<string>(3).fill("agent --no-leader stdio"),
        "agent --no-leader --model test-model stdio",
        "agent --always-approve --no-leader --model test-model stdio",
        "agent --always-approve --no-leader --model test-model stdio",
        "agent --always-approve --no-leader --model test-model stdio",
      ]);
      expect(report).toContain(
        "Launch: arguments full-access, permissionMode default, source load, admitted",
      );
      expect(report).toContain("pass  switch auto to full access");
      expect(report).toContain("pass  turn 5: resume after a restart");
    }
    expect(report).toContain(
      "arguments auto, permissionMode " +
        (script === "new-auto" ? "auto" : "default") +
        ", admitted",
    );
    expect(report).toContain("arguments full-access, permissionMode bypassPermissions, admitted");
    expect(report).toContain("pass  Grok Build opening evidence");
    expect(report).toContain(approvals ? "session/load: prompted" : "session/resume: prompted");
    expect(report).not.toMatch(/stand-in-session|[a-f0-9]{48}|option-[a-z]|@example/u);
    expect(lines.every((l) => l.length <= 600)).toBe(true);
  },
  60000,
);

test("unrelated and unrecognised data cannot establish a session or appear in the report", () => {
  const report = grokReport(
    [
      {
        session: "other",
        direction: "from",
        message: { method: "_x.ai/hooks/event", params: { permissionMode: "default" } },
      },
      { session: "one", direction: "to", message: { id: 1, method: "initialize" } },
      {
        session: "one",
        direction: "from",
        message: {
          id: 1,
          result: { authMethods: Array.from({ length: 51 }, () => ({ id: "private" })) },
        },
      },
    ],
    "one",
  );
  expect(report[0].passed).toBe(false);
  expect(JSON.stringify(report)).not.toContain("private");
});

function exchanges(path: string, fault = "") {
  const entries: AcpLogged[] = [];
  const add = (direction: AcpLogged["direction"], message: AcpLogged["message"]) =>
    entries.push({ session: "one", direction, message });
  for (const method of ["session/new", path]) {
    const fresh = method === "session/new";
    const full = !fresh && fault === "full";
    const sessionId = "s";
    const capabilities =
      path === "session/load" || (fault === "unadvertised" && !fresh) ? {} : { resume: {} };
    add("to", { method: "initialize", id: 1, params: { protocolVersion: 1 } });
    add("from", {
      id: 1,
      result: {
        protocolVersion: fault === "version" && !fresh ? 2 : 1,
        _meta: { defaultAuthMethodId: "cached_token" },
        authMethods: [{ id: "cached_token" }],
        agentCapabilities: {
          _meta: { "x.ai/hooks": {} },
          sessionCapabilities: capabilities,
          loadSession: path === "session/load" && (fresh || fault !== "unadvertised"),
        },
      },
    });
    add("to", {
      method,
      id: 2,
      params: {
        ...(!fresh && { sessionId }),
        _meta: grok.opening!.metadata("[private]", full ? "full-access" : "auto"),
      },
    });
    const event = {
      method: "_x.ai/hooks/event",
      params: {
        sessionId,
        hookCallbackId: "[private]",
        hookEventName: "session_start",
        permissionMode: full ? "bypassPermissions" : "default",
      },
    };
    add("from", event);
    add("from", {
      id: 2,
      result: {
        sessionId: !fresh && fault === "wrong session" ? "other" : sessionId,
        modes: { currentModeId: fault === "plan" ? "plan" : "default" },
      },
    });
    if (fault === "mode update")
      add("from", {
        method: "session/update",
        params: {
          sessionId,
          update: { sessionUpdate: "current_mode_update", currentModeId: "plan" },
        },
      });
    if (fault === "switch")
      add("to", { method: "session/set_mode", params: { sessionId, modeId: "default" } });
    if (fault === "duplicate") add("from", event);
    if (fault === "different") add("from", { ...event, params: { ...event.params, extra: true } });
    add("to", { method: "session/prompt", id: 3, params: { sessionId } });
  }
  return entries;
}

function transcript(path: string, fault = "") {
  return grokReport(exchanges(path, fault), "one")[0].passed;
}

test("Grok Build prompt failures require both error state and a failed turn end", () => {
  const view = new CheckView();
  const state = vi.spyOn(view, "state", "get").mockReturnValue("done");
  const end = (outcome: "failed" | "stopped", seq: number) =>
    view.applyItems([{ kind: "turn-end", id: String(seq), seq, rev: seq, time: 0, outcome }]);
  end("failed", 1);
  expect(grokFailure(view)).toBeUndefined();
  state.mockReturnValue("error");
  expect(grokFailure(view)).toContain("failed");
  end("stopped", 2);
  expect(grokFailure(view)).toBeUndefined();
});

test("the replacement needs a new initialization, full access and a prompt", () => {
  const entries = exchanges("session/resume", "full");
  const verify = (log: AcpLogged[]) => grokReport(log, "one", true, "auto", true)[0].passed;
  expect(verify(exchanges("session/resume"))).toBe(false);
  expect(grokReport(entries.slice(0, 6), "one", false, "auto", true)[0].passed).toBe(false);
  expect(verify(entries)).toBe(true);
  expect(verify(entries.filter((_, index) => index !== 6))).toBe(false);
  expect(verify(entries.slice(0, -1))).toBe(false);
});

test("an interrupted check distinguishes the reply, confirmed policy and prompt", () => {
  const entries = exchanges("session/load");
  const before = entries.slice(0, 3);
  const event = entries[3]!;
  const reply = entries[4]!;
  const progress = () => grokReport(before, "one").find((check) => check.name === "session/new");
  expect(progress()).toMatchObject({ passed: false, reason: "failed (missing)" });
  before.push(reply);
  expect(progress()).toMatchObject({ passed: false, reason: "request answered" });
  before.push(event);
  expect(progress()).toMatchObject({ passed: false, reason: "policy confirmed" });
  before.push(entries[5]!);
  expect(progress()).toMatchObject({ passed: true, reason: "prompted" });
});

test("a later prompt cannot turn a refused path into a pass", () => {
  const entries = exchanges("session/load");
  const report = grokReport(
    [
      ...entries.slice(0, 3),
      { session: "one", direction: "from", message: { refusal: "mode-other" } },
      ...entries,
    ],
    "one",
  );
  expect(report.find((row) => row.name === "session/new")).toMatchObject({
    passed: false,
    reason: "failed (mode-other)",
  });
});
test("a continuation cannot replace a missing first prompt", () => {
  const entries = exchanges("session/resume");
  entries.splice(5, 1);
  expect(grokReport(entries, "one")[0].passed).toBe(false);
});

test.each(["session/load", "session/resume"])(
  "%s must reply for the requested conversation",
  (path) => {
    expect(transcript(path)).toBe(true);
    expect(transcript(path, "wrong session")).toBe(false);
    expect(transcript(path, "unadvertised")).toBe(false);
  },
);
test.each(["version", "switch", "mode update"])("the opening check rejects %s", (fault) => {
  expect(transcript("session/resume", fault)).toBe(false);
});
test("unavailable auto skips all four Grok Build approval decisions", async () => {
  const call = async (method: string) => {
    switch (method) {
      case "directory.subscribe":
        return { entities: [] };
      case "agents.list":
        return {
          agents: [
            {
              id: grok.id,
              state: "ready",
              permissionModes: [{ mode: "full-access", enforcedBy: "agent" }],
            },
          ],
        };
      case "projects.add":
        return { project: { id: "p" } };
      case "projects.setTrust":
        return {};
      default:
        throw new Error(method);
    }
  };
  const results = await runApprovalChecks(
    { call } as unknown as Parameters<typeof runApprovalChecks>[0],
    new CheckView(),
    grok,
    {
      project: "p",
      trustProject: "t",
      readEntries: async () => [],
      announce: () => {},
      signal: new AbortController().signal,
      timing: defaultTiming,
      launched: () => false,
    },
  );
  expect(results.filter((r) => r.skipped && r.passed).map((r) => r.name)).toEqual([
    "approval",
    "denial",
    "approve command",
    "deny command",
  ]);
});
