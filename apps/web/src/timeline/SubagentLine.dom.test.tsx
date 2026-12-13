import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { timelineItemSchema } from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { listAgents } from "../new-session/agents";
import { SourceProvider, type TimelineListener } from "../sessions/data";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { timelineItem } from "../sessions/server-items";
import { agentWith, createAgentSource, deferred, type AgentSource } from "../test/agents";
import { toolItem } from "../test/timeline";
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
    reset: () => listener.reload({ items: [run], hasOlder: false }),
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

test.each([true, false])(
  "a late reply (success %s) cannot affect a replacement with the same name and depth",
  async (success) => {
    const { user, source, stop } = await show();
    const response = deferred<Outcome<void>>();
    stop.mockReturnValueOnce(response.promise);
    await user.click(stopButton());
    source.write("s", { ...run, status: "done" });
    source.write("s", { ...run, id: "new" });
    await frame();
    await act(async () => response.resolve(success ? ok(undefined) : failed("Stale")));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("done")).toBeTruthy();
    await user.click(stopButton());
    expect(stop).toHaveBeenLastCalledWith("s", "new");
  },
);

test("a queued end, a changed agent and a withdrawn capability block a press before the next paint", async () => {
  const { source, stop } = await show();
  const button = stopButton();
  source.put({ sessions: [session("s", { agent: "new" })] });
  fireEvent.click(button);
  source.put({ sessions: [session("s", { agent: "other" })] });
  source.write("s", { ...run, status: "done" });
  fireEvent.click(button);
  expect(stop).not.toHaveBeenCalled();
  await frame();
  expect(screen.queryByText("Stop")).toBeNull();
  source.write("s", { ...run, id: "new" });
  await frame();
  const next = stopButton();
  next.focus();
  source.listAgents.mockResolvedValue(ok([agentWith("other", { subagents: true })]));
  await act(async () => {
    listAgents(source);
    await Promise.resolve();
    next.click();
  });
  expect(stop).not.toHaveBeenCalled();
  expect(screen.queryByText("Stop")).toBeNull();
  expect(document.activeElement).toBe(disclosure());
});

test.each(["reset", "reconnect"])(
  "a press during %s cannot reach a new run with the same id",
  async (change) => {
    const { source, stop, reset } = await show();
    const button = stopButton();
    act(() => {
      if (change === "reset") reset();
      else source.reconnect();
      button.click();
    });
    expect(stop).not.toHaveBeenCalled();
    if (change === "reconnect") {
      expect(screen.queryByText("Stop")).toBeNull();
      await act(async () => listAgents(source));
    }
    expect(stopButton()).not.toBe(button);
  },
);

test("a temporary loss of Stop does not free a pending action for another press", async () => {
  const { source, stop, user } = await show();
  const response = deferred<Outcome<void>>();
  stop.mockReturnValue(response.promise);
  await user.click(stopButton());
  source.listAgents.mockResolvedValueOnce(ok([]));
  await act(async () => listAgents(source));
  expect(screen.queryByText("Stopping…")).toBeNull();
  expect(document.activeElement).toBe(disclosure());
  await act(async () => listAgents(source));
  await user.click(screen.getByRole("button", { name: "Stopping… Reviewer" }));
  expect(stop).toHaveBeenCalledOnce();
  await act(async () => response.resolve(failed("Refused")));
  expect(screen.getByRole("alert").textContent).toBe("Refused");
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

test.each(["reset", "reconnect", "session", "source"])(
  "%s discards the old control, error and late reply",
  async (change) => {
    const { user, source, stop, reset, rerender } = await show();
    const response = deferred<Outcome<void>>();
    stop.mockReturnValueOnce(response.promise);
    const button = stopButton();
    await user.click(button);
    if (change === "reset") act(reset);
    if (change === "reconnect") act(source.reconnect);
    if (change === "session") await act(async () => rerender(view(source, 1)));
    if (change === "source") {
      const other = sourceFor();
      await act(async () => {
        listAgents(other);
        rerender(view(other));
      });
    }
    if (change === "reconnect") {
      expect(screen.queryByText("Stop")).toBeNull();
      await act(async () => listAgents(source));
    }
    expect(stopButton()).not.toBe(button);
    await act(async () => response.resolve(failed("Late failure")));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(stop).toHaveBeenCalledOnce();
  },
);

test.each([
  [
    "kind",
    toolItem(run.seq, { kind: "read", path: "file", lines: null }, "running", {
      id: run.id,
      rev: 2,
    }),
  ],
  ["sequence", { ...run, seq: 2, rev: 2 }],
] as const)("Stop checks a queued change of %s before paint", async (_, item) => {
  const { push, stop } = await show();
  push(item);
  fireEvent.click(stopButton());
  expect(stop).not.toHaveBeenCalled();
});

test("two presses before the button redraws send Stop once", async () => {
  const { stop } = await show();
  stop.mockResolvedValue(ok(undefined));
  const button = stopButton();
  await act(async () => {
    button.click();
    button.click();
  });
  expect(stop).toHaveBeenCalledOnce();
});

test("a disappearing Stop leaves focus elsewhere alone", async () => {
  const { source } = await show();
  const region = screen.getByRole("region", { name: "Conversation" });
  region.focus();
  const moved = vi.fn();
  disclosure().addEventListener("focus", moved);
  source.write("s", { ...run, status: "done" });
  await frame();
  expect(screen.queryByText("Stop")).toBeNull();
  expect(moved).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(region);
});

const progress = { tokens: 0, toolUses: 0, lastTool: null, summary: null };
test.each([
  ["name", { name: "Name\u0001" }],
  ["description", { description: "Description\u0001" }],
  ["last tool", { progress: { ...progress, lastTool: "Read\u0001" } }],
  ["summary", { progress: { ...progress, summary: "Reading\u0001" } }],
  ["run failure", { status: "failed", error: "Failed\u0001" }],
] as const)("control characters are marked in the %s", (_, fields) => {
  render(<TimelineEntry item={{ ...run, ...fields }} header={false} now={T0} />);
  fireEvent.click(screen.getByRole("button"));
  expect(
    screen.getByRole("article").querySelector('[data-hidden-character="U+0001"]'),
  ).toBeTruthy();
});

test("control characters are marked in a Stop refusal", async () => {
  const { user, stop } = await show();
  stop.mockResolvedValueOnce(failed("Refused\u0001"));
  await user.click(stopButton());
  expect(screen.getByRole("alert").querySelector('[data-hidden-character="U+0001"]')).toBeTruthy();
});
