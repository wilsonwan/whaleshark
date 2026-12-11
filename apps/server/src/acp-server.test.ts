import { describe, expect, test, vi } from "vite-plus/test";
import {
  addedPath,
  addedText,
  closingText,
  commandOutput,
  defaultText,
  fetchText,
  modifiedPath,
  otherText,
  searchText,
  thinkText,
  thoughtPieces,
} from "./acp-stand-in-scripts.ts";
import { antigravity } from "./antigravity.ts";
import { acpTest } from "./test-acp-hooks.ts";
import {
  checkOrder,
  connect,
  kinds,
  known,
  start,
  startSession,
  states,
  timeline,
  turn,
  useSessionServers,
} from "./test-session-server.ts";

vi.setConfig({ testTimeout: 60_000 });

useSessionServers();

describe.each([antigravity, acpTest])("a turn of $name", (hooks) => {
  test("default goes working then done, and the timeline holds the user's message and every item in its final version", async () => {
    await start("acp");
    const client = await connect();
    const session = await startSession(client, hooks.id);
    expect(states(client, session)).toEqual(["idle"]);

    expect(await turn(client, session, "default")).toBe("done");
    expect(states(client, session)).toEqual(["idle", "working", "done"]);

    const items = await timeline(client, session);
    checkOrder(items);
    expect(kinds(items)).toEqual([
      "user",
      "thinking",
      "agent",
      "tool:command",
      "tool:edit",
      "tool:edit",
      "tool:read",
      "tool:search",
      "tool:fetch",
      "tool:other",
      "tool:other",
      "agent",
    ]);
    const [
      user,
      thinking,
      message,
      command,
      added,
      modified,
      read,
      search,
      fetch,
      think,
      other,
      end,
    ] = known(items);
    expect(user).toMatchObject({ kind: "user", text: "default" });
    expect(thinking).toMatchObject({ text: thoughtPieces.join(""), streaming: false });
    expect(message).toMatchObject({
      author: hooks.name,
      model: null,
      text: defaultText.join(""),
      streaming: false,
    });
    expect(command).toMatchObject({
      status: "done",
      tool: { kind: "command", command: "pnpm test", output: commandOutput, exitCode: 0 },
    });
    expect(added).toMatchObject({
      status: "done",
      tool: {
        kind: "edit",
        changes: [
          {
            change: "added",
            path: addedPath,
            hunks: [
              {
                oldStart: 0,
                newStart: 1,
                lines: [{ kind: "added", text: addedText.trimEnd() }],
              },
            ],
          },
        ],
      },
    });
    expect(modified).toMatchObject({
      status: "done",
      tool: {
        kind: "edit",
        changes: [
          {
            change: "modified",
            path: modifiedPath,
            hunks: [
              {
                lines: [
                  { kind: "context", text: "export function names(listing) {" },
                  { kind: "removed", text: "  return listing;" },
                  { kind: "added", text: "  return listing.map(trim);" },
                  { kind: "context", text: "}" },
                ],
              },
            ],
          },
        ],
      },
    });
    expect(read).toMatchObject({
      status: "done",
      tool: { kind: "read", path: modifiedPath, lines: null },
    });
    expect(search).toMatchObject({
      status: "done",
      tool: { kind: "search", query: "TODO", path: null, output: searchText },
    });
    expect(fetch).toMatchObject({
      status: "done",
      tool: { kind: "fetch", url: "https://example.com/docs", output: fetchText },
    });
    expect(think).toMatchObject({
      status: "done",
      tool: { kind: "other", name: "Think about the order", output: thinkText },
    });
    expect(other).toMatchObject({
      status: "done",
      tool: {
        kind: "other",
        name: "lookup",
        summary: "Look a note up",
        input: JSON.stringify({ query: "stand-in" }),
        output: JSON.stringify({ text: otherText }),
      },
    });
    expect(end).toMatchObject({ author: hooks.name, text: closingText, streaming: false });
  });
});
