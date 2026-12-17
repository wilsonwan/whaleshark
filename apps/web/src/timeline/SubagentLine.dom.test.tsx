import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { timelineItemSchema } from "@whaleshark/protocol";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { createMachinesStore } from "../machines/store";
import { listAgents, useListAgentsWhenShown } from "../new-session/agents";
import { SourceProvider, useSource, useSourceState, type TimelineListener } from "../sessions/data";
import { mergedSource } from "../sessions/merged-source";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { timelineItem } from "../sessions/server-items";
import { agentWith, createAgentSource, deferred, type AgentSource } from "../test/agents";
import { fakeMachines, localSummary } from "../test/machines";
import { agent, connectedState, fakeServer, machine, result, sessionEntity } from "../test/server";
import { session, T0 } from "../test/sessions";
import { TimelineEntry } from "./Items";
import type { SubagentItem } from "./model";
import { Timeline } from "./Timeline";

const run: SubagentItem = {
  id: "opaque/id",
  kind: "subagent",
  seq: 1,
  rev: 1,
  time: T0,
  name: "Reviewer",
  description: "Read the changes",
  status: "running",
  progress: null,
  result: null,
  resultCut: false,
  duration: null,
  depth: null,
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "Date"], now: T0 });
});
afterEach(() => {
  vi.useRealTimers();
});

const frame = () => act(() => vi.advanceTimersToNextFrame());

function sourceFor(items = [run], supported = true) {
  const agent = agentWith("other", { subagents: !supported, stopSubagent: supported });
  return createAgentSource({
    sessions: [session("s", { agent: agent.id }), session("t", { agent: agent.id })],
    agents: [agent],
    timelines: { s: items, t: [run] },
  });
}

function view(source: AgentSource, index = 0) {
  return (
    <SourceProvider source={source}>
      <Timeline session={source.getState()!.sessions[index]!} />
    </SourceProvider>
  );
}

async function show(source = sourceFor()) {
  const stop = vi.spyOn(source, "stopSubagent");
  const parent = vi.spyOn(source, "stop");
  const subscribe = source.subscribeTimeline;
  let listener: TimelineListener;
  source.subscribeTimeline = (id, next) => {
    listener = next;
    return subscribe(id, next);
  };
  const user = userEvent.setup();
  const result = render(view(source));
  await act(async () => listAgents(source));
  return {
    source,
    stop,
    parent,
    user,
    ...result,
    push: listener!.item,
  };
}

const stopButton = () => screen.getByRole("button", { name: "Stop Reviewer" });
const disclosure = () => screen.getByRole("button", { name: /Reviewer .*running/ });

test("the collapsed line reveals the supplied fields and opens a bounded report with safe links", async () => {
  const user = userEvent.setup();
  const max = Number.MAX_SAFE_INTEGER;
  const fill = (n: number) => "🐋".repeat(n - 1) + "\u202e";
  const report =
    "**Check** [safe](https://example.org) [bad](javascript:alert) [file](file:///tmp/report)\n\n";
  const item = timelineItem(
    timelineItemSchema.parse({
      ...run,
      status: "failed",
      name: fill(100),
      description: fill(1000),
      depth: 16,
      progress: { toolUses: max, tokens: max, lastTool: fill(200), summary: fill(400) },
      result: report + fill(16000 - report.length),
      resultCut: true,
      duration: max,
      error: "**" + fill(996) + "**",
    }),
  );
  render(<TimelineEntry item={item} header={false} now={T0} />);
  const line = screen.getByRole("button");
  expect(line.getAttribute("aria-expanded")).toBe("false");
  for (const text of [
    fill(100),
    fill(1000),
    fill(200),
    fill(400),
    "failed",
    "Depth 16",
    "9,007,199,254,740,991 tools · 9,007,199,254,740,991 tokens",
  ])
    expect(line.textContent).toContain(text);
  expect(line.querySelectorAll('[data-hidden-character="U+202E"]')).toHaveLength(4);
  expect(screen.queryByText("Check")).toBeNull();
  await user.click(line);
  const details = document.getElementById(line.getAttribute("aria-controls")!)!;
  expect(details.textContent).toContain(fill(16000 - report.length));
  expect(details.textContent).toContain("**" + fill(996) + "**");
  expect(details.textContent).toContain("Duration 150119987579m 00s");
  expect(details.querySelectorAll("strong")).toHaveLength(1);
  expect(details.querySelector("strong")?.textContent).toBe("Check");
  expect(details.querySelectorAll('[data-hidden-character="U+202E"]')).toHaveLength(2);
  expect(screen.getByText("Report cut short")).toBeTruthy();
  expect(screen.getAllByRole("link")).toHaveLength(1);
  expect(screen.getByRole("link", { name: "safe" }).getAttribute("rel")).toBe(
    "noopener noreferrer",
  );
  expect(screen.getAllByRole("article")).toHaveLength(1);
  await user.click(line);
  expect(screen.queryByText("Report cut short")).toBeNull();
});

test("zero, empty and absent fields survive expansion and a late result without adding a message", async () => {
  const initial = { ...run, name: null, description: "" };
  const { user, source, stop } = await show(sourceFor([initial]));
  const line = screen.getByRole("button", { name: "Subagent running" });
  expect(screen.getByRole("button", { name: "Stop Subagent" })).toBeTruthy();
  await user.click(line);
  const article = screen.getByRole("article");
  expect(article.textContent?.replaceAll(" ", "")).toBe("SubagentrunningStop");
  source.write("s", {
    ...initial,
    status: "done",
    depth: 1,
    duration: 0,
    progress: { tokens: 0, toolUses: 0, lastTool: null, summary: null },
  });
  await frame();
  expect(screen.getByText("Duration 0.0s")).toBeTruthy();
  expect(line.textContent).toContain("Depth 1 done 0 tools · 0 tokens");
  expect(article.querySelector("a")).toBeNull();
  source.write("s", { ...initial, status: "done", result: "**Read** the file", resultCut: false });
  source.write("s", { id: "note", time: T0, kind: "notice", text: "3 subagents omitted" });
  await frame();
  expect(article.querySelector("strong")?.textContent).toBe("Read");
  expect(line.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("note").textContent).toBe("3 subagents omitted");
  expect(screen.getAllByRole("article")).toEqual([article]);
  expect(screen.queryByText("Report cut short")).toBeNull();
  expect(stop).not.toHaveBeenCalled();
});

test("Tab, Enter and Space reach separate buttons and a successful Stop stays busy until the ending revision", async () => {
  const { user, source, stop, parent } = await show();
  const response = deferred<Outcome<void>>();
  stop.mockReturnValue(response.promise);
  const line = disclosure();
  const button = stopButton();
  screen.getByRole("region", { name: "Conversation" }).focus();
  await user.tab();
  expect(document.activeElement).toBe(line);
  await user.keyboard("{Enter}");
  expect(line.getAttribute("aria-expanded")).toBe("true");
  await user.keyboard(" ");
  expect(line.getAttribute("aria-expanded")).toBe("false");
  await user.tab();
  expect(document.activeElement).toBe(button);
  await user.keyboard(" ");
  expect(button.textContent).toBe("Stopping…");
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(button.getAttribute("aria-disabled")).toBe("true");
  await user.keyboard("{Enter}");
  fireEvent.click(button);
  await act(async () => response.resolve(ok(undefined)));
  source.write("s", {
    ...run,
    progress: { tokens: 1240, toolUses: 3, lastTool: "Read", summary: "Reviewing" },
  });
  await frame();
  expect(line.textContent).toContain("3 tools · 1,240 tokens · Read · Reviewing");
  expect(document.activeElement).toBe(button);
  expect(button.textContent).toBe("Stopping…");
  expect(stop.mock.calls).toEqual([["s", run.id]]);
  expect(parent).not.toHaveBeenCalled();
  source.write("s", { ...run, status: "stopped" });
  await frame();
  expect(document.activeElement).toBe(line);
  expect(screen.getByText("stopped")).toBeTruthy();
  expect(screen.queryByText("Stopping…")).toBeNull();
});

test("only a person retries a failed Stop, even on progress, and a sibling runs independently", async () => {
  const second = { ...run, id: "second", seq: 2, rev: 2 };
  const { user, source, stop } = await show(sourceFor([run, second]));
  const [one, two] = screen.getAllByRole("article");
  const button = within(one!).getByRole("button", { name: "Stop Reviewer" });
  stop.mockResolvedValueOnce(failed("Lost\u200b reply"));
  button.focus();
  await user.keyboard("{Enter}");
  expect(within(one!).getByRole("alert").querySelector("[data-hidden-character]")).toBeTruthy();
  expect(within(two!).queryByRole("alert")).toBeNull();
  source.write("s", { ...run, description: "More" });
  await frame();
  expect(screen.getByRole("alert").textContent).toBe("Lost\u200b reply");
  expect(stop).toHaveBeenCalledOnce();
  await user.click(within(two!).getByRole("button", { name: "Stop Reviewer" }));
  await frame();
  expect(within(two!).getByText("stopped")).toBeTruthy();
  await user.click(button);
  expect(screen.queryByRole("alert")).toBeNull();
  await frame();
  expect(stop.mock.calls).toEqual([
    ["s", run.id],
    ["s", "second"],
    ["s", run.id],
  ]);
  expect(screen.getAllByText("stopped")).toHaveLength(2);
});

test("runs remain readable without an agent or Stop capability", async () => {
  const { source, user } = await show(sourceFor([run], false));
  await user.click(disclosure());
  expect(screen.queryByText("Stop")).toBeNull();
  source.listAgents.mockResolvedValue(ok([]));
  await act(async () => listAgents(source));
  expect(disclosure().getAttribute("aria-expanded")).toBe("true");
  expect(screen.queryByText("Stop")).toBeNull();
});

test("a reconnect or a change of session discards the old control, error and late reply", async () => {
  const { user, source, stop, rerender } = await show();
  const first = deferred<Outcome<void>>();
  const second = deferred<Outcome<void>>();
  stop.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const button = stopButton();
  await user.click(button);
  act(source.reconnect);
  expect(screen.queryByText("Stop")).toBeNull();
  await act(async () => listAgents(source));
  const reconnected = stopButton();
  expect(reconnected).not.toBe(button);
  await act(async () => first.resolve(failed("Late failure")));
  expect(screen.queryByRole("alert")).toBeNull();
  await user.click(reconnected);
  await act(async () => rerender(view(source, 1)));
  expect(stopButton()).not.toBe(reconnected);
  await act(async () => second.resolve(failed("Late failure")));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(stop).toHaveBeenCalledTimes(2);
});

test("control characters are marked in the name, description, progress and failure", () => {
  const item: SubagentItem = {
    ...run,
    name: "Name\u0001",
    description: "Description\u0001",
    progress: { tokens: 0, toolUses: 0, lastTool: "Read\u0001", summary: "Reading\u0001" },
    status: "failed",
    error: "Failed\u0001",
  };
  render(<TimelineEntry item={item} header={false} now={T0} />);
  fireEvent.click(screen.getByRole("button"));
  expect(
    screen.getByRole("article").querySelectorAll('[data-hidden-character="U+0001"]'),
  ).toHaveLength(5);
});

describe("Stop against a server", () => {
  const method = "sessions.stopSubagent";
  const serverRun = {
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
  const stop = () => stopButton();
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
      fake.replyTo("timeline.fetch", result({ items: [serverRun], older: false }));
    });
    expect(stop()).toBeTruthy();
    function reconnect() {
      fake.setState(connectedState(2));
      fake.subscribed(2, { epoch: "d", seq: 1, reset: false, entities: [] });
    }
    return { fake, source, reconnect };
  }

  test("Stop ignores old capabilities when the new listing withdraws Stop", async () => {
    const { fake, reconnect } = await desktop();
    await act(async () => {
      reconnect();
      fake.replyTo("timeline.subscribe", result(page, 2));
      fake.replyTo("agents.list", listing(2, false));
    });
    await paint();
    await act(async () => screen.queryByRole("button", { name: "Stop Reviewer" })?.click());
    expect(fake.waiting()).not.toContain(method);
    expect(screen.queryByText("Stop")).toBeNull();
    await act(async () => fake.replyTo("agents.list", listing(2)));
    fireEvent.click(stop());
    expect(fake.waiting()).toContain(method);
  });
});
