import { act, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { SourceProvider } from "../sessions";
import { agentWith, createAgentSource } from "../test/agents";
import { session } from "../test/sessions";
import { agentItem, toolItem, userItem } from "../test/timeline";
import { useDisclosure } from "./Disclosure";
import { ReplyText } from "../pictures";
import { Timeline } from "./Timeline";
import { WorkLine } from "./WorkLine";

// The setup file has loaded these modules, and a module that is loaded is not mocked.
vi.hoisted(() => vi.resetModules());
vi.mock("./Disclosure", { spy: true });
vi.mock("../pictures", { spy: true });
vi.mock("./WorkLine", { spy: true });

const turns = 12;

const reply = (text: string) => agentItem(turns * 4 + 1, text, { streaming: true });

const changed = (turn: number) =>
  ({
    change: "added",
    path: `src/${turn}.ts`,
    binary: false,
    hunks: [{ oldStart: 0, newStart: 1, lines: [{ kind: "added", text: "one" }] }],
  }) as const;

const conversation = Array.from({ length: turns }, (_, turn) => [
  userItem(turn * 4 + 1),
  toolItem(turn * 4 + 2, { kind: "command", command: "ls", output: "a", exitCode: 0 }),
  toolItem(turn * 4 + 3, { kind: "edit", changes: [changed(turn)] }),
  agentItem(turn * 4 + 4),
]).flat();

const frame = () =>
  act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

test("a reply that grows draws its own row and no other row of the conversation", async () => {
  const agent = agentWith("other", {});
  const open = session("s", { state: "working", agent: agent.id });
  const source = createAgentSource({
    sessions: [open],
    agents: [agent],
    timelines: { s: [...conversation, reply("One")] },
  });
  render(
    <SourceProvider source={source}>
      <Timeline session={open} />
    </SourceProvider>,
  );
  await screen.findByText("One");
  expect(screen.getAllByText("1 file changed")).toHaveLength(turns - 1);
  const messagesDrawn = vi.mocked(ReplyText);
  messagesDrawn.mockClear();
  vi.mocked(WorkLine).mockClear();
  vi.mocked(useDisclosure).mockClear();

  const versions = ["One two", "One two three"];
  for (const text of versions) {
    source.write("s", reply(text));
    await frame();
    expect(document.querySelector(`[data-item="i${turns * 4 + 1}"] [data-body]`)?.textContent).toBe(
      text,
    );
  }

  expect(messagesDrawn).toHaveBeenCalledTimes(versions.length);
  expect(WorkLine).not.toHaveBeenCalled();
  expect(useDisclosure).not.toHaveBeenCalled();
});
