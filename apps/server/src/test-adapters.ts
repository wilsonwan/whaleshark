import type { AgentAdapter, AdapterOpenOptions } from "./adapter.ts";
import { startAgentProcess } from "./agent-process.ts";
import { fakeAuthor, fakeModel } from "./fake-scripts.ts";

/*
  Adapters that only tests use, through the test entry. They are not agents: each makes one
  situation the fake agent's scripts cannot.
*/

/** An adapter whose turn is played inside the server, by a function given the open options. */
function inProcess(
  id: string,
  play: (options: AdapterOpenOptions, text: string) => void,
): AgentAdapter {
  return {
    id,
    name: `Test agent ${id}`,
    open: async (options) => ({
      startTurn: (text) => play(options, text),
      interrupt: () => options.report({ type: "turn-ended", outcome: "interrupted" }),
      close: async () => {},
    }),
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
  async open({ sessionId, folder, report, rawLog, log }) {
    const agent = await startAgentProcess({
      command: missingCommand,
      args: [],
      folder,
      sessionId,
      log,
      rawLog,
      onOutput: () => {},
      onExit: (exit) => report({ type: "exited", ...exit }),
    });
    return { startTurn: () => {}, interrupt: () => {}, close: () => agent.close() };
  },
};
