import { expect, test, vi } from "vite-plus/test";
import { plainText } from "./clean-text.ts";
import { transcript } from "./cli-conversations.ts";
import { codexCli } from "./cli-servers.ts";
import { systemSessionClock } from "./timeline.ts";

const request = vi.fn();
vi.mock("./codex-models.ts", () => ({
  isolatedCodex(
    _program: unknown,
    _options: unknown,
    _clock: unknown,
    _purpose: unknown,
    read: (rpc: { request: typeof request }) => unknown,
  ) {
    return read({ request });
  },
}));

test("import marks only later messages in the same turn and adds no turn settings", async ({
  signal,
}) => {
  const user = (id: string, text: string) => ({
    id,
    type: "userMessage",
    content: [{ type: "text", text }],
  });
  const run = (id: string, command: string) => ({
    id,
    type: "commandExecution",
    command,
    status: "completed",
    exitCode: 0,
  });
  const thread = { id: "counts", source: "cli", cwd: "/work", updatedAt: 100 };
  request.mockResolvedValueOnce({ thread }).mockResolvedValueOnce({
    data: [
      {
        id: "second",
        items: [user("u2", "How many columns?"), { type: "agentMessage", id: "a2", text: "Three" }],
      },
      {
        id: "first",
        items: [
          user("blank", "   "),
          user("u1", "Count the rows"),
          run("c1", "count rows"),
          { type: "agentMessage", id: "progress", text: "Checking the total." },
          user("correction", "Skip the header"),
          user("second-correction", "And the footer?"),
          run("c2", "count data"),
          { type: "agentMessage", id: "a1", text: "Twelve" },
        ],
      },
    ],
  });
  const [imported] = await codexCli(
    { command: "agent", args: [] },
    { env: {}, clean: plainText, signal },
    systemSessionClock,
    thread.id,
  );
  const items = imported?.items ?? [];
  expect(items).toMatchObject([
    { kind: "user", text: "Count the rows" },
    { kind: "tool", tool: { command: "count rows" } },
    { kind: "agent", text: "Checking the total." },
    { kind: "user", text: "Skip the header", continuesTurn: true },
    { kind: "user", text: "And the footer?", continuesTurn: true },
    { kind: "tool", tool: { command: "count data" } },
    { kind: "agent", text: "Twelve" },
    { kind: "user", text: "How many columns?" },
    { kind: "agent", text: "Three" },
  ]);
  const messages = items.filter((item) => item.kind === "user");
  expect(messages.map((item) => item.continuesTurn)).toEqual([undefined, true, true, undefined]);
  for (const item of items) expect(item).not.toHaveProperty("turn");
});

test("an import without turn ids keeps each user message independent", () => {
  const sink = transcript(plainText);
  sink.user("Find the title");
  sink.user("Find the author", { files: [{ type: "localImage" }] });
  expect(sink.items()).toEqual([
    { kind: "user", text: "Find the title", time: 0 },
    { kind: "user", text: "Find the author\nImage", time: 0 },
  ]);
});
