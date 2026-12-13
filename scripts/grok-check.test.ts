import { grok } from "../apps/server/src/grok.ts";
import { runApprovalChecks } from "./acp-approvals-check.ts";
import { CheckView, defaultTiming } from "./claude-code-check.ts";
import type { AcpLogged } from "./acp-check.ts";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, onTestFinished } from "vite-plus/test";
import { acpStandInPath, grokStandInVersion } from "../apps/server/src/test-setups.ts";
import { runAcpCheck, checkedAgents } from "./acp-check.ts";
import { grokReport } from "./grok-check.ts";

test.each(["conversation", "approvals", "usage"])(
  "the Grok Build check uses only the isolated stand-in, %s",
  async (selection) => {
    const approvals = selection === "approvals";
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
exec "${process.execPath}" --disable-sigusr1 "${acpStandInPath}" "${grokStandInVersion}" 0 ${approvals ? "load" : "resume"},close,${selection === "usage" ? "usage" : "check"} "$@"`,
    );
    expect(checkedAgents.grok.configFiles).toEqual([]);
    const lines: string[] = [];
    const exit = await runAcpCheck({
      agent: "grok",
      approvals,
      usage: selection === "usage",
      env: { HOME: home, PATH: bin, SHELL: join(bin, "shell"), TMPDIR: home },
      root: home,
      out: (l) => lines.push(l),
      answer: async ({ details }) => {
        if (details.kind !== "approval") throw new Error("unexpected question");
        const allow = !details.title.includes("denied");
        return { kind: "approval", choice: details.choices.find((c) => c.allows === allow)!.id };
      },
    });
    const report = lines.join("\n");
    expect(exit, report).toBe(0);
    if (selection === "usage") {
      const commands = (await readFile(join(home, "commands"), "utf8")).trim().split("\n");
      expect(commands.filter((command) => command !== "--version")).toEqual([
        "agent --no-leader stdio",
      ]);
      expect(report).toContain("pass  Session and model reports");
      expect(report).toContain("Skipped the plan read");
      expect(report).not.toMatch(/private-request|private-prompt|jsonrpc|Prompt token counts/u);
    } else {
      expect(report).toContain("permissionMode default");
      expect(report).toContain(approvals ? "session/load: observed" : "session/resume: observed");
    }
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

function transcript(path: string, fault = "") {
  const entries: AcpLogged[] = [];
  const add = (direction: AcpLogged["direction"], message: AcpLogged["message"]) =>
    entries.push({ session: "one", direction, message });
  for (const method of ["session/new", path]) {
    const fresh = method === "session/new";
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
      params: { ...(!fresh && { sessionId }), _meta: grok.opening!.metadata("[private]") },
    });
    const event = {
      method: "_x.ai/hooks/event",
      params: {
        sessionId,
        hookCallbackId: "[private]",
        hookEventName: "session_start",
        permissionMode: "default",
      },
    };
    add("from", event);
    add("from", {
      id: 2,
      result: {
        sessionId: !fresh && fault === "wrong session" ? "other" : sessionId,
        ...(fault === "plan" && { modes: { currentModeId: "plan" } }),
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
  return grokReport(entries, "one")[0].passed;
}

test.each(["session/load", "session/resume"])(
  "%s must reply for the requested conversation",
  (path) => {
    expect(transcript(path)).toBe(true);
    expect(transcript(path, "wrong session")).toBe(false);
    expect(transcript(path, "unadvertised")).toBe(false);
  },
);
test.each(["version", "switch", "plan", "mode update"])("the opening check rejects %s", (fault) => {
  expect(transcript("session/resume", fault)).toBe(false);
});
test("only identical repeated starts confirm the opening", () => {
  expect(transcript("session/resume", "duplicate")).toBe(true);
  expect(transcript("session/resume", "different")).toBe(false);
});

test("unavailable ask fails all four Grok Build approval decisions", async () => {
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
              permissionModes: [{ mode: "auto", enforcedBy: "agent" }],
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
  expect(results.filter((r) => !r.passed).map((r) => r.name)).toEqual([
    "approval",
    "denial",
    "approve command",
    "deny command",
  ]);
});
