import { afterEach, expect, test, vi } from "vite-plus/test";
import { createMockSource } from "../sessions/mock";
import { project, session } from "../test/sessions";
import type { Outcome } from "../sessions/project-actions";
import { createMockTerminalSource } from "./mock-source";
import { record } from "./test-data";
import type { Frame } from "./source";

const size = { cols: 80, rows: 24 };
const sessions = () =>
  createMockSource({
    projects: [project("p1")],
    sessions: [
      session("s1"),
      session("s2", { worktree: { branch: "work", state: "missing" } }),
      session("s3", { worktree: { branch: "removed", state: "removed" } }),
      session("s4", { worktree: { branch: "work", state: "ready" } }),
    ],
  });
const value = <T>(result: Outcome<T>) => {
  if (!result.ok) throw Error(result.failure.message);
  return result.value;
};
afterEach(() => vi.useRealTimers());
test("the sample shell edits, interprets only sample commands, and keeps a bounded screen", async () => {
  const source = createMockTerminalSource(sessions());
  const port = source("local", 0, "s1");
  const t = value(await port.create(size)).terminal;
  let text = "";
  const decoder = new TextDecoder();
  const read = (frame: Frame) => {
    if (frame instanceof Uint8Array) {
      expect(frame.length).toBeLessThanOrEqual(65536);
      text += decoder.decode(frame, { stream: true });
    }
  };
  const attachment = port.attach(t.id, read);
  expect(value(await attachment.reply).snapshotBytes).toBe(text.length);
  expect(text).toContain("/code/p1 $ ");
  const type = async (data: string) => {
    text = "";
    value(await port.input(t.id, data));
    return text;
  };
  expect(await type("hx\x7flp\x1b[D\x1b[De\x1b[C\r")).toContain("help ls clear colors");
  expect(await type("ls\r")).toContain("README.md");
  expect(await type("colors\r")).toContain("\x1b[97mcolour 15");
  expect(await type("unknown\r")).toContain("command not found");
  expect(await type("long\r")).toContain("line 5000");
  await attachment.detach();
  text = "";
  const again = port.attach(t.id, read);
  expect(text).not.toContain("line 1\r");
  expect(text).toContain("line 3978\r\n");
  expect(text).not.toContain("line 3977\r\n");
  expect(await type("clear\r")).toContain("\x1b[3J");
  await type("title " + "🐋".repeat(201) + "\r");
  expect(value(await port.list()).terminals[0]?.title).toBe("🐋".repeat(200));
  expect(await type("x".repeat(65536))).toHaveLength(65536);
  expect(await type("é")).toBe("");
  expect(await port.input(t.id, "x".repeat(65537))).toMatchObject({ ok: false });
  expect(await type("\rexit -1\rexit 256\rexit 1.2\r")).toContain("command not found");
  await type("exit 255\r");
  expect(value(await port.list()).terminals[0]?.exit?.code).toBe(255);
  expect(await port.input(t.id, "a")).toMatchObject({ failure: { code: "terminal_exited" } });
  expect(await port.resize(t.id, size)).toMatchObject({ failure: { code: "terminal_exited" } });
  await again.detach();
  await port.close(t.id);
  expect(await port.attach(t.id, read).reply).toMatchObject({ failure: { code: "not_found" } });
});
test("mock limits, worktrees, failures and agent activity while shown", async () => {
  const start = Date.UTC(2025, 0, 1);
  vi.useFakeTimers({ now: start });
  const source = createMockTerminalSource(sessions(), [record({ startedBy: "agent" })]);
  const port = source("local", 0, "s1");
  const t = async () => value(await port.list()).terminals[0]!;
  vi.advanceTimersByTime(8000);
  expect((await t()).agentInputAt).toBeNull();
  const a = port.attach("t1", () => {});
  vi.advanceTimersByTime(8000);
  expect((await t()).agentInputAt).toBe(start + 16000);
  source.fail("detach", { message: "detach" });
  expect(await a.detach()).toMatchObject({ failure: { message: "detach" } });
  vi.advanceTimersByTime(8000);
  expect((await t()).agentInputAt).toBe(start + 16000);
  for (const [id, code] of [
    ["s2", "worktree_missing"],
    ["s3", "worktree_removed"],
  ] as const)
    expect(await source("local", 0, id).create(size)).toMatchObject({ failure: { code } });
  expect(value(await source("local", 0, "s4").create(size)).terminal.folder).toContain(
    "worktrees/s4",
  );
  for (const cols of [19, 401]) {
    expect(await port.create({ ...size, cols })).toMatchObject({ ok: false });
    expect(await port.resize("t1", { ...size, cols })).toMatchObject({ ok: false });
  }
  expect(value(await port.resize("t1", { cols: 400, rows: 200 })).terminal.rows).toBe(200);
  for (let i = 1; i < 8; i++) value(await port.create({ cols: 20, rows: 5 }));
  expect(await port.create(size)).toMatchObject({ failure: { code: "too_many_terminals" } });
  for (const action of ["input", "resize", "close"] as const)
    source.fail(action, { message: action });
  expect(await port.input("t1", "abc")).toMatchObject({ failure: { message: "input" } });
  expect(await port.resize("t1", size)).toMatchObject({ failure: { message: "resize" } });
  expect(await port.close("t1")).toMatchObject({ failure: { message: "close" } });
  const full = createMockTerminalSource(
    sessions(),
    Array.from({ length: 31 }, (_, i) =>
      record({ id: "t" + i, target: { session: "s" + (i + 10) } }),
    ),
  )("local", 0, "s1");
  value(await full.create(size));
  expect(await full.create(size)).toMatchObject({ failure: { code: "too_many_terminals" } });
});

test("detaching stops output and unsubscribing stops sample terminal events", async () => {
  const source = createMockTerminalSource(sessions(), [record()]);
  const port = source("local", 0, "s1");
  const change = vi.fn(),
    receive = vi.fn();
  const stop = port.watch(change);
  const a = port.attach("t1", receive);
  value(await a.reply);
  value(await port.input("t1", "x"));
  expect(change).toHaveBeenCalledOnce();
  expect(receive).toHaveBeenCalledTimes(2);
  stop();
  await a.detach();
  value(await port.input("t1", "y"));
  expect(change).toHaveBeenCalledOnce();
  expect(receive).toHaveBeenCalledTimes(2);
});

test("the sample snapshot keeps 4 MiB exactly and drops the oldest row one byte beyond", async () => {
  const port = createMockTerminalSource(sessions(), [record()])("local", 0, "s1");
  const prompt = "/code/p1 $ ";
  const row = "title " + "x".repeat(65536 - 6 - prompt.length - 2);
  for (let i = 0; i < 63; i++) value(await port.input("t1", row + "\r"));
  value(await port.input("t1", "x".repeat(65536 - prompt.length)));
  for (const size of [4194304, 4194304 - 65536 + 1]) {
    let bytes = 0;
    const attachment = port.attach("t1", (frame) => {
      if (frame instanceof Uint8Array) bytes += frame.length;
    });
    expect(value(await attachment.reply).snapshotBytes).toBe(size);
    expect(bytes).toBe(size);
    await attachment.detach();
    value(await port.input("t1", "y"));
  }
});
