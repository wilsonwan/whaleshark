import { expect, test, vi } from "vite-plus/test";
import { maxUploadTransfer } from "@whaleshark/protocol";
import { connectedState, fakeServer, result } from "../test/server";
import { createTerminalServerSource } from "./source";
import { terminalList } from "./list";
import { record } from "./test-data";

const t = record();
const other = record({ id: "t2", name: "Terminal 2" });
const size = { cols: 80, rows: 24 };
const target = { session: "s1" };
function setup() {
  const fake = fakeServer(connectedState(1));
  const source = createTerminalServerSource(fake.server);
  const port = source("local", 1, "s1");
  return { ...fake, port, source };
}
const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};
test("terminal methods, watch and stream share the original connection, independently of uploads", async () => {
  const f = setup();
  const { port } = f;
  const change = vi.fn(),
    receive = vi.fn();
  const stop = port.watch(change);
  const list = port.list(),
    create = port.create(size),
    input = port.input(t.id, "x"),
    resize = port.resize(t.id, size),
    close = port.close(t.id);
  const first = port.attach(t.id, receive);
  const transfer = maxUploadTransfer + 1;
  expect(f.requests).toMatchObject([
    { method: "terminals.list", params: { target, watch: true } },
    { method: "terminals.create", params: { target, ...size } },
    { method: "terminals.input", params: { terminal: t.id, data: "x" } },
    { method: "terminals.resize", params: { terminal: t.id, ...size } },
    { method: "terminals.close", params: { terminal: t.id } },
    { method: "terminals.attach", params: { terminal: t.id, transfer } },
  ]);
  for (const request of f.requests) expect(request.options).toEqual({ connection: 1 });
  const frame = {
    kind: "data",
    machine: "local",
    connection: 1,
    transfer,
    bytes: Uint8Array.of(5),
  } as const;
  f.frame({ ...frame, machine: "other" });
  f.frame({ ...frame, connection: 2 });
  f.frame({ ...frame, transfer: 1 });
  const resync = { transfer, offset: 10, snapshotBytes: 20 };
  f.frame(frame);
  f.emit({ kind: "event", name: "terminals.resync", data: resync, connection: 1 });
  f.frame(frame);
  expect(receive.mock.calls.flat()).toEqual([frame.bytes, resync, frame.bytes]);
  for (const terminal of [
    record({ target: { project: "p1" } }),
    record({ target: { session: "s2" } }),
    t,
  ])
    f.emit({ kind: "event", name: "terminals.changed", connection: 1, data: { terminal } });
  f.emit({ kind: "event", name: "terminals.removed", connection: 2, data: { terminal: t.id } });
  f.emit({ kind: "event", name: "terminals.removed", connection: 1, data: { terminal: t.id } });
  expect(change.mock.calls.flat()).toEqual([t, t.id]);
  const detach = first.detach();
  expect(f.requests.at(-1)).toMatchObject({ method: "terminals.detach", params: { transfer } });
  const second = f.source("local", 1, "s1").attach(t.id, receive);
  expect(f.requests.at(-1)?.params).toEqual({ terminal: t.id, transfer: transfer + 1 });
  f.frame(frame);
  expect(receive).toHaveBeenCalledTimes(3);
  stop();
  f.emit({ kind: "invalid" });
  expect(change).toHaveBeenCalledTimes(2);
  const attach = { terminal: t, offset: 12, snapshotBytes: 0 };
  const results = [
    { terminals: [t] },
    { terminal: t },
    {},
    { terminal: t },
    {},
    attach,
    {},
    attach,
  ];
  for (const value of results) f.reply(result(value));
  expect(
    await Promise.all([list, create, input, resize, close, first.reply, detach, second.reply]),
  ).toEqual(results.map((value) => ({ ok: true, value })));
});
test("failures keep codes, cap messages by code point and reject a stale reply", async () => {
  const f = setup();
  const a = f.port.list(),
    b = f.port.list(),
    c = f.port.list(),
    d = f.port.list();
  f.reply({ outcome: "error", message: "old", code: "unknown_method" });
  f.reply({ outcome: "error", message: "🐋".repeat(2001), code: "terminals_unavailable" });
  f.reply(result({ terminals: [] }, 2));
  f.reply({ outcome: "failure", reason: "timeout" });
  expect(await a).toMatchObject({
    failure: { message: "The server is too old to run terminals." },
  });
  expect(await b).toMatchObject({
    failure: { code: "terminals_unavailable", message: "🐋".repeat(2000) },
  });
  expect(await c).toMatchObject({ failure: { code: "connection_lost" } });
  expect(await d).toMatchObject({ failure: { code: "timeout" } });
});
test("changes win over list and create, removals win over late replies, and a burst needs only one more list", async () => {
  const f = setup();
  const list = terminalList("s1", {});
  const stop = list.connect(f.port, "empty");
  const changed = (terminal: typeof t) =>
    f.emit({ kind: "event", connection: 1, name: "terminals.changed", data: { terminal } });
  const remove = (terminal: string) =>
    f.emit({ kind: "event", connection: 1, name: "terminals.removed", data: { terminal } });
  const updated = record({ title: "new" });
  changed(updated);
  remove("t2");
  f.reply(result({ terminals: [t, other] }));
  await flush();
  expect(list.state.records).toEqual([updated]);
  const create = list.create();
  changed({ ...other, title: "second" });
  f.reply(result({ terminal: other }));
  await create;
  expect(list.state.selected?.title).toBe("second");
  expect(list.state.records).toHaveLength(2);
  remove("unknown");
  remove("t2");
  expect(list.state.selected).toEqual(updated);
  const late = list.create();
  remove("t2");
  f.reply(result({ terminal: other }));
  await late;
  expect(list.state.records).toEqual([updated]);
  for (let i = 0; i < 33; i++) remove("unknown" + i);
  for (let i = 0; i < 50; i++) f.emit({ kind: "invalid" });
  expect(f.waiting()).toEqual(["terminals.list"]);
  f.reply(result({ terminals: [updated] }));
  await flush();
  expect(f.waiting()).toEqual(["terminals.list"]);
  stop();
  f.reply(result({ terminals: [other] }));
  await flush();
  expect(list.state.records).toEqual([updated]);
});
test("a failed create relists before another attempt and an abandoned create cannot change the new selection", async () => {
  const f = setup();
  const list = terminalList("s1", {});
  const stop = list.connect(f.port, "always");
  f.reply(result({ terminals: [t] }));
  await flush();
  expect(list.state.starting).toBe(true);
  await list.create();
  expect(f.waiting()).toEqual(["terminals.create"]);
  f.reply({ outcome: "failure", reason: "timeout" });
  await flush();
  expect(list.state.startFailure?.code).toBe("timeout");
  await list.create();
  expect(f.waiting()).toEqual(["terminals.list"]);
  f.reply(result({ terminals: [t] }));
  await flush();
  stop();
  list.connect(f.source("local", 2, "s1"));
  f.reply(result({ terminal: other }));
  f.reply(result({ terminals: [t] }, 2));
  await flush();
  expect(list.state.records).toEqual([t]);
  expect(f.waiting()).toEqual([]);
});
test("close confirmation follows identity and removal selects next then previous", async () => {
  const f = setup();
  const list = terminalList("s1", { id: "t2" });
  list.connect(f.port);
  f.reply(result({ terminals: [t, other, record({ id: "t3" })] }));
  await flush();
  await list.close(other);
  expect(list.state.confirmation).toEqual(other);
  for (const id of ["t2", "t3"]) {
    f.emit({ kind: "event", connection: 1, name: "terminals.removed", data: { terminal: id } });
    expect(list.state.confirmation).toBeUndefined();
    expect(list.state.selected?.id).toBe(id === "t2" ? "t3" : "t1");
  }
  await list.close(other, true);
  expect(f.waiting()).toEqual([]);
  const close = list.close(t, true);
  f.reply({ outcome: "error", code: "not_found", message: "removed" });
  await close;
  expect(list.state.notice?.message).toBe("removed");
  expect(f.waiting()).toEqual(["terminals.list"]);
});

test("a replacement view cannot overlap an unanswered input or send after detaching", async () => {
  const f = setup();
  const first = f.port.input("t1", "first");
  const next = f.source("local", 1, "s1");
  const cancel = new AbortController();
  const stale = next.input("t1", "stale", cancel.signal);
  const last = next.input("t1", "last");
  cancel.abort();
  expect(f.waiting()).toEqual(["terminals.input"]);
  f.reply(result({}));
  await first;
  expect(await stale).toMatchObject({ ok: false });
  expect(f.requests.map((request) => request.params)).toEqual([{ terminal: "t1", data: "last" }]);
  f.reply(result({}));
  expect(await last).toMatchObject({ ok: true });
});

test("an explicit open never replaces a terminal removed during the first list", async () => {
  const f = setup();
  const list = terminalList("s1", {});
  list.connect(f.port, "empty");
  f.emit({ kind: "event", connection: 1, name: "terminals.removed", data: { terminal: t.id } });
  f.reply(result({ terminals: [t] }));
  await flush();
  expect(list.state.records).toEqual([]);
  expect(f.waiting()).toEqual([]);
});

test("a desktop without data frames refuses attachment before enabling input", async () => {
  const f = setup();
  delete f.server.onData;
  const attachment = f.port.attach(t.id, vi.fn());
  expect(f.waiting()).toEqual([]);
  expect(await attachment.reply).toMatchObject({
    failure: { message: "The server is too old to run terminals." },
  });
  await attachment.detach();
  expect(f.waiting()).toEqual([]);
});

test("32 distinct changes fit, a 33rd needs a fresh list even during creation", async () => {
  const f = setup();
  const list = terminalList("s1", {});
  list.connect(f.port);
  const remove = (id: number) =>
    f.emit({
      kind: "event",
      connection: 1,
      name: "terminals.removed",
      data: { terminal: "gone-" + id },
    });
  for (let i = 0; i < 32; i++) remove(i);
  remove(0);
  f.reply(result({ terminals: [t] }));
  await flush();
  expect(f.waiting()).toEqual([]);
  expect(list.state.records).toEqual([t]);
  const create = list.create();
  for (let i = 0; i < 33; i++) remove(i);
  f.reply(result({ terminal: other }));
  await create;
  expect(list.state.records).toEqual([t]);
  expect(f.waiting()).toEqual(["terminals.list"]);
  for (let i = 0; i < 33; i++) remove(i);
  f.reply(result({ terminals: [other] }));
  await flush();
  expect(list.state.records).toEqual([t]);
  expect(f.waiting()).toEqual(["terminals.list"]);
  f.reply(result({ terminals: [t, other] }));
  await flush();
  expect(list.state.records).toEqual([t, other]);
  expect(f.waiting()).toEqual([]);
});

test("a removed or wrong-session creation is reconciled before another attempt", async () => {
  const f = setup();
  const list = terminalList("s1", {});
  list.connect(f.port);
  f.reply(result({ terminals: [t] }));
  await flush();
  for (const terminal of [other, record({ id: "t3", target: { session: "s2" } })]) {
    const create = list.create();
    f.emit({
      kind: "event",
      connection: 1,
      name: "terminals.removed",
      data: { terminal: other.id },
    });
    f.reply(result({ terminal }));
    await create;
    expect(list.state.records).toEqual([t]);
    expect(f.waiting()).toEqual(["terminals.list"]);
    f.reply(result({ terminals: [t] }));
    await flush();
    expect(f.waiting()).toEqual([]);
  }
});

test("an old create arriving after the new list cannot add a tab or change selection", async () => {
  const f = setup();
  const list = terminalList("s1", {});
  const stop = list.connect(f.port, "always");
  f.reply(result({ terminals: [] }));
  await flush();
  expect(f.waiting()).toEqual(["terminals.create"]);
  stop();
  list.connect(f.source("local", 2, "s1"));
  f.replyTo("terminals.list", result({ terminals: [t] }, 2));
  await flush();
  f.reply(result({ terminal: other }));
  await flush();
  expect(list.state.records).toEqual([t]);
  expect(list.state.selected).toEqual(t);
  expect(f.waiting()).toEqual([]);
});

test("reusing a terminal id invalidates both the open dialog and its close action", async () => {
  const f = setup();
  const list = terminalList("s1", {});
  list.connect(f.port);
  f.reply(result({ terminals: [t] }));
  await flush();
  await list.close(t);
  expect(list.state.confirmation).toBe(t);
  const replacement = record({ createdAt: t.createdAt + 1 });
  f.emit({
    kind: "event",
    connection: 1,
    name: "terminals.changed",
    data: { terminal: replacement },
  });
  expect(list.state.confirmation).toBeUndefined();
  await list.close(t, true);
  expect(f.waiting()).toEqual([]);
  expect(list.state.selected).toBe(replacement);
});

test("a late close reply leaves a terminal created with the same id alone", async () => {
  const f = setup();
  const list = terminalList("s1", {});
  list.connect(f.port);
  f.reply(result({ terminals: [t] }));
  await flush();
  const close = list.close(t, true);
  const replacement = record({ createdAt: t.createdAt + 1 });
  f.emit({
    kind: "event",
    connection: 1,
    name: "terminals.changed",
    data: { terminal: replacement },
  });
  f.reply(result({}));
  await close;
  expect(list.state.records).toEqual([replacement]);
});

test("page requests are scoped to the active connection, terminal and transfer", async () => {
  const f = setup();
  const open = vi.fn();
  const attachment = f.port.attach(t.id, vi.fn(), open);
  const url = "http://localhost:4321/";
  const transfer = maxUploadTransfer + 1;
  const send = (connection: number, terminal: string, number: number) =>
    f.emit({
      kind: "event",
      connection,
      name: "terminals.openPage",
      data: { terminal, transfer: number, url },
    });
  f.replyTo("terminals.attach", result({ terminal: t, offset: 0, snapshotBytes: 0 }));
  await attachment.reply;
  send(2, t.id, transfer);
  send(1, other.id, transfer);
  send(1, t.id, transfer + 1);
  expect(open).not.toHaveBeenCalled();
  send(1, t.id, transfer);
  const detached = attachment.detach();
  send(1, t.id, transfer);
  f.replyTo("terminals.detach", result({}));
  await detached;
  expect(open.mock.calls).toEqual([[url]]);
});
