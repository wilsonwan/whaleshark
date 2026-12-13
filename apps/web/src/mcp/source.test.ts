import { expect, test, vi } from "vite-plus/test";
import { liveSource, restart } from "../test/server";
import { sampleDirectory } from "./mock";
import { outcome, signIn, stale, uncertain, unsupported, type Bridge } from "./source";
import { failed, ok } from "../sessions/project-actions";

test("sync distinguishes missing, empty, populated and reset, and writes only to the reviewed connection", async () => {
  const { source, fake } = await liveSource();
  expect(source.getState()?.mcp).toBeUndefined();
  const changed = vi.fn();
  source.subscribe(changed);
  const empty = { servers: [], switches: [] };
  fake.changed(1, "e1", 1, 2, [{ kind: "mcp", id: "machine", seq: 2, data: empty }]);
  expect(changed).toHaveBeenCalledWith(expect.objectContaining({ mcp: empty }));
  const directory = sampleDirectory();
  fake.changed(1, "e1", 2, 3, [{ kind: "mcp", id: "machine", seq: 3, data: directory }]);
  expect(source.getState()?.mcp).toEqual(directory);
  expect(fake.waiting().filter((m) => m.startsWith("mcp."))).toEqual([]);
  const target = { connection: source.getConnection(), directory };
  const remove = { method: "mcp.remove", params: { id: "docs" } } as const;
  expect(await source.changeMcp!({ ...target, directory: empty }, remove)).toEqual(failed(stale));
  const sent = source.changeMcp!(target, remove);
  expect(fake.requests.at(-1)).toMatchObject({ ...remove, options: { connection: 1 } });
  fake.replyTo("mcp.remove", { outcome: "failure", reason: "timeout" });
  expect(await sent).toEqual(failed(uncertain, "uncertain"));
  await restart(fake);
  expect(source.getState()?.mcp).toBeUndefined();
  expect(changed).toHaveBeenCalledWith(expect.objectContaining({ mcp: null }));
  expect(await source.changeMcp!(target, remove)).toEqual(failed(stale));
  expect(fake.waiting()).not.toContain("mcp.remove");
  source.close();
});

test("credential errors discard code and message, other messages stop at 2000 code points", () => {
  const echo = { outcome: "error", code: "untrusted", message: "🐋".repeat(2001) } as const;
  expect(JSON.stringify(outcome("mcp.setSecret", echo))).not.toMatch(/untrusted|🐋/u);
  expect(outcome("mcp.setSecret", { ...echo, code: "unknown_method" })).toEqual(
    failed(unsupported, "unknown_method"),
  );
  expect(outcome("mcp.update", echo)).toEqual(failed("🐋".repeat(2000)));
});

test.each([
  "signed_in",
  "cancelled",
  "timed_out",
  "authentication_failed",
  "untrusted",
  "limit_reached",
])("native sign-in filters progress and result %s", async (result) => {
  const off = vi.fn(),
    cancel = vi.fn(),
    progress = vi.fn();
  let send: (value: unknown) => void = () => {};
  const api: Bridge = {
    start: vi.fn(async () => result),
    cancel,
    onProgress(listener) {
      send = listener;
      return off;
    },
  };
  const controller = new AbortController();
  const reply = signIn(api, "local", {
    method: "signIn",
    server: "tasks",
    signal: controller.signal,
    progress,
  });
  expect(api.start).toHaveBeenCalledExactlyOnceWith("local", "tasks");
  for (const [machine, server, stage] of [
    ["local", "other", "waiting"],
    ["000000000001", "tasks", "waiting"],
    ["local", "tasks", "untrusted"],
    ["local", "tasks", "waiting"],
  ])
    send({ machine, server, stage });
  expect(progress).toHaveBeenCalledExactlyOnceWith("waiting");
  if (result === "cancelled") controller.abort();
  const value = await reply;
  expect(value.ok).toBe(result === "signed_in");
  expect(JSON.stringify(value)).not.toContain("untrusted");
  if (result === "signed_in") expect(value).toEqual(ok(undefined));
  if (result === "timed_out") expect(JSON.stringify(value)).toContain("expired");
  expect(off).toHaveBeenCalledOnce();
  controller.abort();
  expect(cancel).toHaveBeenCalledTimes(result === "cancelled" ? 1 : 0);
});
