import type { TimelineItem } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { checkAdapterModes } from "./agent-modes.ts";
import { idleCloseMs, sender } from "./sessions.ts";
import { batchMs } from "./timeline.ts";
import { testAdapter } from "./test-sessions.ts";
import { setup, message, projectId, tick } from "./sessions-test-support.ts";

test("a child run identifies its session live, on catch-up and in history", async () => {
  const { sessions, running, report, items, directory } = setup();
  const session = await running();
  const events: TimelineItem[] = [];
  const { seq } = sessions.subscribe({ session }, (event) => events.push(...event.items)).result;
  const start = {
    project: projectId,
    agent: "test",
    [sender]: { session, signal: new AbortController().signal, childStart: { parent: session } },
  };
  const { id } = sessions.start(start).session;
  sessions.send({ session: id, text: "go" });
  await tick();
  report({ type: "turn-ended", outcome: "done" });
  const runs = (rows: readonly TimelineItem[]) => rows.filter((row) => row.kind === "subagent");
  expect(runs(events)).toMatchObject([
    { status: "running", child: id },
    { status: "done", child: id },
  ]);
  expect(runs(items(session))).toMatchObject([{ child: id }]);
  const cursor = { epoch: directory.epoch, seq };
  expect(runs(sessions.subscribe({ session, cursor }, () => {}).result.items)).toEqual(
    runs(items(session)),
  );
});

describe("subagents of the open adapter session", () => {
  const capabilities = { subagents: true, stopSubagent: true };
  const content = {
    kind: "subagent",
    name: null,
    description: "Check",
    depth: 1,
    status: "running",
    progress: null,
    duration: null,
    result: null,
    resultCut: false,
  };
  const added = { type: "item-added", key: "private", content } as const;
  const changed = (fields: Record<string, unknown>) =>
    ({ ...added, type: "item-changed", content: { ...content, ...fields } }) as const;
  const done = { type: "turn-ended", outcome: "done" } as const;
  test("a stop capability requires reporting", () => {
    expect(() =>
      checkAdapterModes([testAdapter("test", undefined, { stopSubagent: true }).adapter]),
    ).toThrow(/without reporting/);
  });

  test("idle updates and another run keep their envelope and reach live and returning readers", async () => {
    const { sessions, running, report, items, directory, clock, stops, last } = setup({
      capabilities,
    });
    const session = await running();
    report(added);
    report(done);
    const first = items(session)[1]!;
    expect(first).toMatchObject({ kind: "subagent", status: "running" });
    const { id, seq, time, rev } = first;
    const events: TimelineItem[] = [];
    sessions.subscribe({ session }, (event) => events.push(...event.items));
    clock.advance(500);
    report(changed({ status: "done", duration: 500 }));
    report(changed({ status: "done", duration: 500, result: "Report" }));
    report(changed({ description: "Second run" }));
    const after = items(session)[1]!;
    expect(after).toMatchObject({
      id,
      seq,
      time,
      rev: rev + 3,
      status: "running",
      description: "Second run",
    });
    expect(events.map((item) => item.rev)).toEqual([rev + 1, rev + 2, rev + 3]);
    expect(
      sessions.subscribe({ session, cursor: { epoch: directory.epoch, seq: rev } }, () => {}).result
        .items,
    ).toEqual([after]);
    report({ ...added, key: "unseen" });
    report({ ...changed({}), content: message("ignored") });
    expect(items(session)).toEqual([expect.objectContaining({ kind: "user" }), after]);
    const stopping = sessions.stopSubagent({ session, item: id });
    expect(stops.map((stop) => stop.key)).toEqual(["private"]);
    report(changed({ status: "stopped", duration: 10 }));
    await expect(sessions.stopSubagent({ session, item: id })).rejects.toMatchObject({
      code: "invalid_params",
    });
    stops[0]!.resolve({ outcome: "stopped" });
    expect(await stopping).toEqual({});
    expect(last().interrupts).toBe(0);
    expect(items(session)[1]).toMatchObject({ id, status: "stopped" });
  });

  test("missing, wrong-session and wrong-kind items come before the capability and state checks", async () => {
    const { running, report, items, sessions } = setup({ capabilities: { subagents: true } });
    const session = await running();
    report(added);
    report(changed({ status: "done", duration: 1 }));
    report(done);
    const item = items(session)[1]!.id;
    for (const params of [
      { session: "missing", item },
      { session, item: "missing" },
      { session: await running(), item },
      { session, item: items(session)[0]!.id },
    ]) {
      await expect(sessions.stopSubagent(params)).rejects.toMatchObject({ code: "not_found" });
    }
    await expect(sessions.stopSubagent({ session, item })).rejects.toMatchObject({
      code: "unsupported",
    });
  });

  test("one ten-second deadline, concurrent stops, late answers and bounded refusals", async () => {
    const { running, report, items, sessions, clock, stops } = setup({ capabilities });
    const session = await running();
    report(added);
    report({ ...added, key: "another" });
    clock.advance(batchMs);
    const stop = () => sessions.stopSubagent({ session, item: items(session)[1]!.id });
    const first = stop();
    const second = sessions.stopSubagent({ session, item: items(session)[2]!.id });
    stops[1]!.resolve({ outcome: "failed", text: "a\n" + "🐋".repeat(1024) });
    await expect(second).rejects.toMatchObject({
      code: "agent_unavailable",
      message: "a " + "🐋".repeat(1021) + "…",
    });
    clock.advance(9999);
    await expect(stop()).rejects.toMatchObject({ code: "session_busy" });
    clock.advance(1);
    await expect(first).rejects.toMatchObject({ code: "timed_out" });
    const retry = stop();
    stops[0]!.resolve({ outcome: "stopped" });
    await expect(stop()).rejects.toMatchObject({ code: "session_busy" });
    stops[2]!.resolve({ outcome: "stopped" });
    expect(await retry).toEqual({});
    expect(items(session)[1]).toMatchObject({ status: "running" });
    const interrupt = sessions.stop({ session });
    report(done);
    await interrupt;
    expect(items(session).slice(1, 3)).toMatchObject([
      { status: "stopped" },
      { status: "stopped" },
    ]);
  });

  test("idle release keeps synchronous reports and discards events and stop replies after replacement", async () => {
    const { running, report, items, sessions, clock, last, stops, failures } = setup({
      capabilities,
    });
    const session = await running();
    const old = last().options.report;
    report(added);
    report({ ...added, key: "second" });
    report(done);
    clock.advance(idleCloseMs - 1);
    const stopping = sessions.stopSubagent({ session, item: items(session)[1]!.id });
    failures.reportOnClose = [changed({ status: "done", result: "Last", duration: 7 })];
    clock.advance(1);
    await expect(stopping).rejects.toMatchObject({ code: "agent_unavailable" });
    expect(items(session).slice(1)).toMatchObject([
      { status: "done", result: "Last" },
      { status: "stopped" },
    ]);
    sessions.send({ session, text: "again" });
    await tick();
    report(added);
    report(done);
    old(changed({ status: "failed", error: "Late" }));
    stops[0]!.resolve({ outcome: "stopped" });
    expect(items(session).at(-1)).toMatchObject({ status: "running" });
    report({ type: "exited", code: 0, signal: null });
    expect(items(session).at(-1)).toMatchObject({ status: "stopped" });
  });

  test.each([true, false])("crash recovery settles an open item once, idle = %s", async (idle) => {
    const { running, report, db, clock, items } = setup({ capabilities });
    const session = await running();
    report(added);
    if (idle) report(done);
    clock.advance(batchMs);
    const first = items(session)[1]!;
    const next = setup({ db, capabilities });
    next.sessions.recover();
    expect(next.state(session)).toBe(idle ? "done" : "stopped");
    expect(next.items(session)[1]).toMatchObject({
      id: first.id,
      status: "stopped",
      duration: null,
      rev: first.rev + 1,
    });
    expect(next.items(session).filter((item) => item.kind === "turn-end")).toMatchObject(
      idle ? [] : [{ outcome: "interrupted" }],
    );
    expect(next.opened).toHaveLength(0);
  });

  test("server shutdown flushes pending items and closes runs even between turns", async () => {
    const { running, report, sessions, db } = setup({ capabilities });
    const session = await running();
    report(added);
    report(done);
    await sessions.close();
    expect(setup({ db }).items(session)[1]).toMatchObject({ status: "stopped", duration: 0 });
  });
});
