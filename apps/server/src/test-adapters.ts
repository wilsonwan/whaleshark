import type { OfferedMode } from "@whaleshark/protocol";
import type { AgentAdapter, AdapterOpenOptions, AdapterSession } from "./adapter.ts";
import { startAgentProcess } from "./agent-process.ts";
import { fakeAuthor, fakeModel } from "./fake-scripts.ts";
import { fullAccessOnly } from "./test-sessions.ts";

/*
  Adapters that only tests use, through the test entry. They are not agents: each makes one
  situation the fake agent's scripts cannot.
*/

const noCapabilities = {
  models: false,
  compact: false,
  contextUsage: false,
  limits: false,
  limitStop: false,
  spendReset: false,
  subagents: false,
  stopSubagent: false,
  relayedServers: false,
  steer: false,
  images: false,
  files: false,
  commands: false,
};

const noModels = async () => [];

const noModelSwitch: Pick<AdapterSession, "compact" | "setModel"> = {
  compact: () => {},
  setModel: async () => ({ outcome: "refused", text: "This test agent offers no choice of model" }),
};

/** An adapter whose turn is played inside the server, by a function given the open options. */
function inProcess(
  id: string,
  play: (options: AdapterOpenOptions, text: string) => void,
): AgentAdapter {
  return {
    id,
    name: `Test agent ${id}`,
    permissionModes: fullAccessOnly,
    capabilities: noCapabilities,
    listModels: noModels,
    check: async () => ({ state: "ready", version: null }),
    open: async (options) => ({
      startTurn: (text) => play(options, text),
      interrupt: () => options.report({ type: "turn-ended", outcome: "interrupted" }),
      steer: () => {},
      ...noModelSwitch,
      answer: () => {},
      setMode: async () => ({ outcome: "switched" }),
      close: async () => {},
    }),
  };
}

export function modesAdapter(id: string, permissionModes: readonly OfferedMode[]): AgentAdapter {
  return {
    id,
    name: `Test agent ${id}`,
    permissionModes,
    capabilities: noCapabilities,
    listModels: noModels,
    check: async () => ({ state: "ready", version: null }),
    open: () => Promise.reject(new Error("The test opens no session")),
  };
}

/** How many items the `pager` adapter adds in a turn: with the user's message, 120. */
export const pagerItems = 119;

/** Adds 119 finished messages in one turn, so that the timeline holds 120 items. */
export const pagerAdapter = inProcess("pager", ({ report }) => {
  for (let index = 1; index <= pagerItems; index++) {
    report({
      type: "item-added",
      key: `message-${index}`,
      content: {
        kind: "agent",
        author: fakeAuthor,
        model: fakeModel,
        text: `Message ${index}`,
        streaming: false,
      },
    });
  }
  report({ type: "turn-ended", outcome: "done" });
});

export const commanderAdapter: AgentAdapter = {
  ...inProcess("commander", ({ sessionId, report }) => {
    report({
      type: "commands",
      commands: [{ name: `for-${sessionId}`, description: null, hint: null }],
    });
    report({ type: "turn-ended", outcome: "done" });
  }),
  capabilities: { ...noCapabilities, commands: true },
};

/** How many raw log lines the `loud` adapter writes in a turn, each of 64 KiB. */
export const loudLines = 300;

/** Writes about 19 MiB to the raw log in one turn, so that it rotates. */
export const loudAdapter = inProcess("loud", ({ report, rawLog }) => {
  const line = "r".repeat(64 * 1024);
  for (let index = 0; index < loudLines; index++) rawLog(line);
  report({ type: "turn-ended", outcome: "done" });
});

/** A program that does not exist. */
export const missingCommand = "/nonexistent/whaleshark-test-agent";

/** An adapter whose agent cannot be started: its command does not exist. */
export const missingAdapter: AgentAdapter = {
  id: "missing",
  name: "Test agent missing",
  permissionModes: fullAccessOnly,
  capabilities: noCapabilities,
  listModels: noModels,
  check: async () => ({ state: "ready", version: null }),
  async open({ sessionId, folder, report, rawLog, log, env, processes }) {
    const agent = await startAgentProcess({
      command: missingCommand,
      args: [],
      env,
      folder,
      sessionId,
      log,
      rawLog,
      processes,
      onOutput: () => {},
      onExit: (exit) => report({ type: "exited", ...exit }),
    });
    return {
      startTurn: () => {},
      interrupt: () => {},
      steer: () => {},
      ...noModelSwitch,
      answer: () => {},
      setMode: async () => ({ outcome: "switched" }),
      close: () => agent.close(),
    };
  },
};

/** How many changes the edit of the `editor` adapter has. */
export const editorChanges = 70_000;

/** An edit of many modified files, each with one hunk of four lines: about 250 bytes a change. */
export function manyChanges(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    change: "modified" as const,
    path: `src/module-${index}/index.ts`,
    binary: false,
    hunks: [
      {
        oldStart: 1,
        newStart: 1,
        lines: [
          { kind: "context" as const, text: `export const name = "module ${index}";` },
          { kind: "removed" as const, text: "export const size = 1;" },
          { kind: "added" as const, text: "export const size = 2;" },
          { kind: "context" as const, text: "export default name;" },
        ],
      },
    ],
    linesOmitted: 0,
  }));
}

/** Adds one finished edit of 70,000 changes, far past the item limit, and ends the turn. */
export const editorAdapter = inProcess("editor", ({ report }) => {
  report({
    type: "item-added",
    key: "edit",
    content: {
      kind: "tool",
      tool: { kind: "edit", changes: manyChanges(editorChanges), changesOmitted: 0 },
      status: "done",
      duration: 1,
    },
  });
  report({ type: "turn-ended", outcome: "done" });
});

export const approverAdapter: AgentAdapter = {
  id: "approver",
  name: "Test agent approver",
  permissionModes: fullAccessOnly,
  capabilities: noCapabilities,
  listModels: noModels,
  check: async () => ({ state: "ready", version: null }),
  open: async ({ report }) => ({
    startTurn: () =>
      report({
        type: "request",
        key: "edit",
        details: {
          kind: "approval",
          title: "Edit files",
          reason: null,
          subject: { kind: "edit", changes: manyChanges(editorChanges), changesOmitted: 0 },
          choices: [
            { id: "yes", label: "Allow", allows: true },
            { id: "no", label: "Deny", allows: false },
          ],
        },
      }),
    interrupt: () => report({ type: "turn-ended", outcome: "interrupted" }),
    steer: () => {},
    ...noModelSwitch,
    answer: () => report({ type: "turn-ended", outcome: "done" }),
    setMode: async () => ({ outcome: "switched" }),
    close: async () => {},
  }),
};

/** The file in the session's folder where the `stray` agent writes the pid of what it started. */
export const strayPidFile = "stray.pid";

/**
 * The `stray` agent's program. At a turn it starts a long-running process, which stays in the
 * agent's process group, and writes its pid to `stray.pid`. For the message `crash` it then exits with code 1;
 * for any other it reports the turn's end and exits with code 0, between turns. The process it
 * started ends on its own after a minute, so that a failed test leaves nothing for long.
 */
const strayProgram = `
const { spawn } = require("node:child_process");
const { writeFileSync } = require("node:fs");
let input = "";
process.stdin.setEncoding("utf8").on("data", (text) => {
  input += text;
  const end = input.indexOf("\\n");
  if (end === -1) return;
  const { text: message } = JSON.parse(input.slice(0, end));
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  writeFileSync(${JSON.stringify(strayPidFile)}, String(child.pid));
  if (message === "crash") process.exit(1);
  process.stdout.write("ended\\n", () => process.exit(0));
});
`;

/** An agent whose process leaves a process it started in its group when it exits. */
export const strayAdapter: AgentAdapter = {
  id: "stray",
  name: "Test agent stray",
  permissionModes: fullAccessOnly,
  capabilities: noCapabilities,
  listModels: noModels,
  check: async () => ({ state: "ready", version: null }),
  async open({ sessionId, folder, report, rawLog, log, env, processes }) {
    const agent = await startAgentProcess({
      command: process.execPath,
      args: ["-e", strayProgram],
      env,
      folder,
      sessionId,
      log,
      rawLog,
      processes,
      onOutput: (text) => {
        if (text.includes("ended")) report({ type: "turn-ended", outcome: "done" });
      },
      onExit: (exit) => report({ type: "exited", ...exit }),
    });
    return {
      startTurn: (text) => agent.write(`${JSON.stringify({ type: "turn", text })}\n`),
      interrupt: () => {},
      steer: () => {},
      ...noModelSwitch,
      answer: () => {},
      setMode: async () => ({ outcome: "switched" }),
      close: () => agent.close(),
    };
  },
};
