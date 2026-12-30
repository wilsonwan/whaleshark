import type { Query } from "@anthropic-ai/claude-agent-sdk";
import { test, expect, vi } from "vite-plus/test";
import { TestClock } from "./test-sessions.ts";
import { ClaudeServers, toolFailure } from "./claude-code-tools.ts";

test("a disabled server is unavailable even after the CLI accepted the configuration", () => {
  const server = { name: "whaleshark", source: "dynamic" };
  expect(toolFailure(true, [{ ...server, status: "disabled" }])).toBe("disabled");
  expect(toolFailure(true, [{ ...server, status: "pending" }])).toBeUndefined();
});

test.each(["check", "delivery", "on time", "failed"])(
  "one ten second deadline for Claude Code's name check and handover (%s)",
  async (scenario) => {
    const clock = new TestClock();
    const confirmed: string[][] = [];
    const notice = vi.fn();
    const servers = new ClaudeServers((names) => confirmed.push([...names]), notice);
    let resume!: () => void;
    const blocked = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const status = vi.fn(async () => {
      if (scenario === "check") await blocked;
      return [{ name: "whaleshark", status: "connected", source: "dynamic" }];
    });
    const add = vi.fn(async () => {
      await blocked;
      if (scenario === "failed") throw new Error("private");
      return { added: ["notes"], removed: [], errors: {} };
    });
    const result = servers.deliver(
      {
        initializationResult: async () => ({ mcp_servers_applied: true }),
        mcpServerStatus: status,
        setMcpServers: add,
      } as unknown as Query,
      [{ name: "notes", url: "http://127.0.0.1:9/mcp/s/notes" }],
      {},
      clock,
    );
    await vi.waitFor(() => expect(scenario === "check" ? status : add).toHaveBeenCalledOnce());
    clock.advance(9999);
    expect(confirmed).toEqual(scenario === "check" ? [] : [["notes"]]);
    if (scenario === "check" || scenario === "delivery") clock.advance(1);
    resume();
    await result;
    await new Promise((resolve) => setImmediate(resolve));
    expect(confirmed.at(-1)).toEqual(scenario === "on time" ? ["notes"] : []);
    expect(add).toHaveBeenCalledTimes(scenario === "check" ? 0 : 1);
    expect(clock.pending).toBe(0);
  },
);
