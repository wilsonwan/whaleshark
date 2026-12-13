import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { createMachinesStore } from "../machines/store";
import { listAgents, useListAgentsWhenShown } from "../new-session/agents";
import { SourceProvider, useSource, useSourceState } from "../sessions/data";
import { mergedSource } from "../sessions/merged-source";
import { subscribeRetryMs } from "../sessions/server-source";
import { fakeMachines, localSummary } from "../test/machines";
import { agent, connectedState, fakeServer, machine, result, sessionEntity } from "../test/server";
import { Timeline } from "./Timeline";

const method = "sessions.stopSubagent";
const run = {
  kind: "subagent",
  id: "run",
  seq: 1,
  rev: 1,
  time: 1,
  name: "Reviewer",
  description: "Read",
  status: "running",
  progress: null,
  result: null,
  resultCut: false,
  duration: null,
  depth: null,
} as const;
const listing = (connection: number, stopSubagent = true) =>
  result(
    { agents: [{ ...agent("fake", "Fake"), capabilities: { steer: false, stopSubagent } }] },
    connection,
  );
const page = { epoch: "e", seq: 1, reset: false, older: false, items: [] };
const stop = () => screen.getByRole("button", { name: "Stop Reviewer" });
const paint = () => act(() => vi.advanceTimersToNextFrame());

function Conversation() {
  const source = useSource();
  const session = useSourceState()!.sessions[0]!;
  useListAgentsWhenShown(source, session.id);
  return <Timeline session={session} />;
}

const clean: Array<() => void> = [];
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  for (const finish of clean.splice(0)) finish();
  vi.useRealTimers();
});

async function desktop() {
  const machines = fakeMachines([localSummary()]);
  const fake = fakeServer(connectedState(1));
  machines.part.server = () => fake.server;
  const store = createMachinesStore(machines.part);
  const merged = mergedSource(store);
  const end = store.start();
  await vi.advanceTimersByTimeAsync(0);
  await act(async () =>
    fake.subscribed(1, {
      epoch: "d",
      seq: 1,
      reset: true,
      entities: [machine("local", 1), sessionEntity("s", 1)],
    }),
  );
  await paint();
  const source = merged.forMachine("local");
  const view = render(
    <SourceProvider source={source}>
      <Conversation />
    </SourceProvider>,
  );
  clean.push(view.unmount, merged.close, end);
  await act(async () => {
    fake.replyTo("agents.list", listing(1));
    fake.replyTo("timeline.subscribe", result(page));
    fake.replyTo("timeline.fetch", result({ items: [run], older: false }));
  });
  expect(stop()).toBeTruthy();
  function reconnect() {
    fake.setState(connectedState(2));
    fake.subscribed(2, { epoch: "d", seq: 1, reset: false, entities: [] });
  }
  return { fake, source, reconnect };
}

test.each(["pending", "failed", "withdrawn"])(
  "Stop ignores old capabilities when the new listing is %s",
  async (state) => {
    const { fake, reconnect, source } = await desktop();
    await act(async () => {
      reconnect();
      fake.replyTo("timeline.subscribe", result(page, 2));
      if (state === "withdrawn") fake.replyTo("agents.list", listing(2, false));
    });
    await paint();
    if (state === "failed") {
      await act(async () =>
        fake.replyTo("agents.list", {
          outcome: "error",
          code: "unsupported",
          message: "Unavailable",
        }),
      );
    }
    await act(async () => screen.queryByRole("button", { name: "Stop Reviewer" })?.click());
    expect(fake.waiting()).not.toContain(method);
    expect(screen.queryByText("Stop")).toBeNull();
    await act(async () => {
      if (state === "failed") listAgents(source);
      fake.replyTo("agents.list", listing(2));
    });
    fireEvent.click(stop());
    expect(fake.waiting()).toContain(method);
  },
);

test.each(["reconnect", "sequence gap"])(
  "Stop cannot pass an ending revision held back by a %s",
  async (cause) => {
    const { fake, reconnect } = await desktop();
    const done = { ...run, status: "done", rev: 3 } as const;
    const connection = cause === "reconnect" ? 2 : 1;
    if (cause === "reconnect") {
      await act(async () => reconnect());
      await paint();
      await act(async () => fake.replyTo("agents.list", listing(2)));
    } else {
      fake.emit({
        kind: "event",
        name: "timeline.changed",
        connection,
        data: { session: "s", epoch: "e", previous: 2, seq: 3, items: [done] },
      });
    }
    expect(fake.waiting()).toContain("timeline.subscribe");
    await act(async () => stop().click());
    expect(fake.waiting()).not.toContain(method);
    await act(async () =>
      fake.replyTo("timeline.subscribe", result({ ...page, seq: 3, items: [done] }, connection)),
    );
    await paint();
    expect(screen.getByText("done")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(fake.waiting()).not.toContain(method);
  },
);

test.each(["acknowledgement", "refusal"])(
  "a directory refresh preserves the Stop %s",
  async (reply) => {
    const { fake } = await desktop();
    fireEvent.click(stop());
    await act(async () =>
      fake.replyTo(
        method,
        reply === "acknowledgement"
          ? result({})
          : { outcome: "error", code: "unsupported", message: "Refused" },
      ),
    );
    fake.changed(1, "d", 2, 3);
    await paint();
    expect(screen.queryByRole("button", { name: /Stop/ })).toBeNull();
    await act(async () => fake.subscribed(1, { epoch: "d", seq: 3, reset: false, entities: [] }));
    await paint();
    await act(async () => fake.replyTo("agents.list", listing(1)));
    if (reply === "acknowledgement") {
      fireEvent.click(screen.getByRole("button", { name: /Stop/ }));
      expect(fake.waiting()).not.toContain(method);
      expect(screen.getByText("Stopping…")).toBeTruthy();
    } else {
      expect(screen.getByRole("alert").textContent).toBe("Refused");
      fireEvent.click(stop());
      expect(fake.waiting()).toContain(method);
    }
  },
);

test("Stop checks an agent change before the merged directory paints", async () => {
  const { fake } = await desktop();
  fake.changed(1, "d", 1, 2, [sessionEntity("s", 2, { agent: "other" })]);
  await act(async () => stop().click());
  expect(fake.waiting()).not.toContain(method);
  await paint();
  expect(screen.queryByText("Stop")).toBeNull();
});

test("Stop is hidden until the directory is live again", async () => {
  const { fake } = await desktop();
  fake.changed(1, "d", 2, 3);
  await paint();
  expect(screen.queryByText("Stop")).toBeNull();
  await act(async () => fake.subscribed(1, { epoch: "d", seq: 3, reset: false, entities: [] }));
  await paint();
  expect(stop()).toBeTruthy();
});

test("a failed timeline catch-up blocks Stop until the subscription succeeds", async () => {
  const { fake } = await desktop();
  fake.emit({
    kind: "event",
    name: "timeline.changed",
    connection: 1,
    data: { session: "s", epoch: "e", previous: 2, seq: 3, items: [] },
  });
  await act(async () =>
    fake.replyTo("timeline.subscribe", { outcome: "failure", reason: "timeout" }),
  );
  await act(async () => stop().click());
  expect(fake.waiting()).not.toContain(method);
  expect(screen.getByRole("alert").textContent).toContain("catch up");
  await vi.advanceTimersByTimeAsync(subscribeRetryMs);
  await act(async () => fake.replyTo("timeline.subscribe", result(page)));
  fireEvent.click(stop());
  expect(fake.waiting()).toContain(method);
});
