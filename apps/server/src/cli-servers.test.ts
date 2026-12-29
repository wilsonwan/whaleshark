import { expect, test, vi } from "vite-plus/test";
import { plainText } from "./clean-text.ts";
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

test("import keeps the start of each turn and leaves corrections inside it", async ({ signal }) => {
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
          { type: "agentMessage", id: "progress", text: "Checking the total" },
          user("correction", "Skip the header"),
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
  const turn = { model: null, effort: null };
  expect(imported?.items).toMatchObject([
    { kind: "user", text: "Count the rows", turn },
    { kind: "tool", tool: { command: "count rows" } },
    { kind: "agent", text: "Checking the total" },
    { kind: "user", text: "Skip the header" },
    { kind: "tool", tool: { command: "count data" } },
    { kind: "agent", text: "Twelve" },
    { kind: "user", text: "How many columns?", turn },
    { kind: "agent", text: "Three" },
  ]);
  expect(imported?.items?.[3]).not.toHaveProperty("turn");
});
