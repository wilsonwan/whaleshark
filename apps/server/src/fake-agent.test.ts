import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import type { AdapterEvent, AdapterSession } from "./adapter.ts";
import { fakeAdapter } from "./fake-agent.ts";
import { MemoryProcesses } from "./test-sessions.ts";

let folder: string;
let session: AdapterSession | undefined;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "ws-fake-"));
});

afterEach(async () => {
  await session?.close();
  session = undefined;
  rmSync(folder, { recursive: true, force: true });
});

async function open(report: (event: AdapterEvent) => void): Promise<AdapterSession> {
  session = await fakeAdapter.open({
    sessionId: "session-1",
    folder,
    mode: "full-access",
    trusted: true,
    reference: undefined,
    report,
    drop: () => {},
    rawLog: () => {},
    log: () => {},
    env: { PATH: process.env.PATH ?? "", LANG: "en_GB.UTF-8" },
    processes: new MemoryProcesses(),
  });
  return session;
}

describe("the fake agent's mode switch", () => {
  test("a program that exits while the switch is pending gives failed, not refused", async () => {
    const events: AdapterEvent[] = [];
    const adapter = await open((event) => events.push(event));
    await adapter.startTurn("switch-exit");
    expect(await adapter.setMode("ask")).toEqual({
      outcome: "failed",
      text: "The fake agent ended before it switched",
    });
    expect(events.some((event) => event.type === "exited")).toBe(true);
  });

  test("a mode the fake offers is switched to, and one it does not is refused", async () => {
    const adapter = await open(() => {});
    expect(await adapter.setMode("ask")).toEqual({ outcome: "switched" });
    expect(await adapter.setMode("auto")).toEqual({
      outcome: "refused",
      text: "The fake agent has no mode auto",
    });
  });
});
