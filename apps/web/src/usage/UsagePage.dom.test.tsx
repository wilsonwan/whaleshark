import { ResetButton } from "./PlanLimits";
import { usageOf } from "./usage";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { AgentLimits } from "@whaleshark/protocol";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { currentView, getHistory } from "../history/history";
import { listAgents } from "../new-session/agents";
import { createMockSource, sampleAgents, sampleSettings } from "../sessions/mock";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { openSettings, showSettingsPage, closeSettings } from "../shell/overlays";
import { deferred, agentWith, createAgentSource } from "../test/agents";
import { renderApp } from "../test/app";
import { project, session, T0, hour } from "../test/sessions";

const wait = { resetsAt: null, action: "none" } as const;
const sample = () =>
  createMockSource({ projects: [project("p1")], sessions: [session("abc", { limitWait: wait })] });
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const resets = () =>
  screen.queryAllByRole<HTMLButtonElement>("button", { name: /Use banked reset/ });
const page = () => within(screen.getByRole("dialog", { name: "Usage" }));
const ready = sampleAgents[0]!;
const entry: AgentLimits = {
  agent: ready.id,
  state: "ok",
  readAt: T0,
  limits: { plan: "Pro", banked: 3, windows: [] },
  spendReset: true,
  message: null,
};
const readings = (row: Partial<AgentLimits> = {}) => ok({ agents: [{ ...entry, ...row }] });

async function open() {
  await act(async () => openSettings("usage"));
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("Activity opens with the keyboard, joins sample readings in agent order and confirms only on Spend", async () => {
  const source = sample();
  const spend = vi.spyOn(source, "spendReset");
  const send = vi.spyOn(source, "send");
  const { user } = renderApp({ source });
  await user.keyboard("{Control>},{/Control}");
  const usage = await screen.findByRole("button", { name: "Usage" });
  button("Agents").focus();
  await user.tab();
  expect(document.activeElement).toBe(button("MCP Servers"));
  await user.tab();
  expect(document.activeElement).toBe(button("Agent Tools"));
  await user.tab();
  expect(document.activeElement).toBe(usage);
  await user.keyboard("{Enter}");
  expect(
    page()
      .getAllByRole("heading", { level: 5 })
      .map((row) => row.textContent),
  ).toEqual(sampleAgents.map((agent) => agent.name));
  expect(page().getByText("Session · All models · 5h")).toBeTruthy();
  expect(page().getByLabelText("Not reported")).toBeTruthy();
  expect(page().getByText("Limit reached")).toBeTruthy();
  expect(page().getByText("Reading…")).toBeTruthy();
  expect(page().getByText("Sign in to read plan limits.")).toBeTruthy();
  expect(page().queryByText("No plan limits are read for Sample agent, not installed.")).toBeNull();
  expect(page().queryByText("No plan limits are read for Sample agent, out of date.")).toBeNull();
  expect(page().getAllByRole("progressbar")).toHaveLength(2);
  expect(
    page().getByRole("progressbar", {
      name: "This computer, Sample agent, Session",
      value: { now: 100 },
    }),
  ).toBeTruthy();
  expect(page().getByRole("progressbar", { name: /Weekly/, value: { now: 42.5 } })).toBeTruthy();
  expect(resets()).toHaveLength(2);
  resets()[0]!.focus();
  await user.keyboard(" ");
  expect(
    screen.getByText(
      "Spend one banked reset of Sample agent on This computer? This cannot be undone.",
    ),
  ).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(button("Cancel")));
  await user.keyboard("{Escape}");
  expect(spend).not.toHaveBeenCalled();
  await user.click(resets()[1]!);
  await user.click(button("Spend"));
  expect(spend.mock.calls).toEqual([[{ agent: ready.id }]]);
  expect(resets().map((b) => b.textContent)).toEqual([
    "Use banked reset (1)",
    "Use banked reset (1)",
  ]);
  expect(page().getByRole("progressbar", { name: /Session/, value: { now: 0 } })).toBeTruthy();
  expect(source.getState()?.sessions[0]?.limitWait).toEqual(wait);
  expect(send).not.toHaveBeenCalled();
});

test("a failed or loading list does not imply missing support, and an absent reading has no action", async () => {
  const source = sample();
  const pending = deferred<Outcome<typeof sampleAgents>>();
  renderApp({ source });
  vi.spyOn(source, "listAgents").mockReturnValueOnce(pending.promise).mockResolvedValueOnce(ok([]));
  await open();
  expect(page().getByText("Loading agents…")).toBeTruthy();
  await act(async () => pending.resolve(failed("Agent list failed")));
  expect(page().getByText("Agent list failed")).toBeTruthy();
  expect(page().queryByText(/No plan limits/)).toBeNull();
  await act(async () => {
    fireEvent.click(button("Retry"));
  });
  expect(page().queryByText("No agents are listed.")).toBeNull();
  vi.spyOn(source, "listAgents").mockResolvedValueOnce(
    ok([agentWith("other", { limits: true, spendReset: true })]),
  );
  await act(async () => listAgents(source, true));
  expect(page().queryByText("No reading is available.")).toBeNull();
  expect(resets()).toHaveLength(0);
});

test("reads coalesce, retain previous figures, pause when hidden or closed and resume with the server cache", async () => {
  vi.useFakeTimers({ now: T0 });
  const source = sample();
  const read = vi.spyOn(source, "usageLimits");
  renderApp({ source });
  await open();
  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  await advance(9999);
  expect(read.mock.calls).toEqual([[{}]]);
  read.mockResolvedValueOnce(readings({ state: "waiting", limits: null, readAt: null }));
  await advance(1);
  expect(read).toHaveBeenCalledTimes(2);
  expect(page().getByText("Previous reading")).toBeTruthy();
  expect(page().getByText("Read at 12:00")).toBeTruthy();
  const pending = deferred<ReturnType<typeof readings>>();
  read.mockReturnValueOnce(pending.promise);
  await advance(10_000);
  await advance(300_000);
  expect(read).toHaveBeenCalledTimes(3);
  await act(async () => pending.resolve(readings({ state: "failed", limits: null, readAt: null })));
  expect(page().getByText("Could not read plan limits.")).toBeTruthy();
  expect(page().getByText("Previous reading")).toBeTruthy();
  expect(page().getAllByRole("progressbar")).toHaveLength(2);
  expect(resets()).toHaveLength(0);
  await advance(299_999);
  expect(read).toHaveBeenCalledTimes(3);
  await advance(1);
  expect(read.mock.calls[3]).toEqual([{}]);
  const hidden = vi.spyOn(document, "hidden", "get");
  async function hide(value: boolean) {
    hidden.mockReturnValue(value);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
  }
  await hide(true);
  await advance(hour);
  expect(read).toHaveBeenCalledTimes(4);
  await hide(false);
  expect(read).toHaveBeenCalledTimes(5);
  read.mockResolvedValueOnce(failed("Busy"));
  await act(async () => {
    fireEvent.click(button("Refresh usage"));
  });
  expect(page().getByText("Busy")).toBeTruthy();
  await act(async () => {
    fireEvent.click(button("Retry"));
  });
  expect(read.mock.calls.slice(5)).toEqual([[{ refresh: true }], [{ refresh: true }]]);
  await act(async () => closeSettings());
  await advance(hour);
  expect(read).toHaveBeenCalledTimes(7);
});

test("a reconnect supersedes the previous read and a changed listing withdraws confirmation", async () => {
  const source = createAgentSource({ sessions: [] });
  const pending = deferred<ReturnType<typeof readings>>();
  vi.spyOn(source, "usageLimits")
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(readings());
  const spend = vi.spyOn(source, "spendReset");
  const { user } = renderApp({ source });
  await open();
  await act(async () => source.reconnect());
  await act(async () => pending.resolve(failed("Old connection")));
  expect(page().getByText("Pro")).toBeTruthy();
  await user.click(resets()[0]!);
  source.listAgents.mockResolvedValueOnce(ok([{ ...ready, state: "signed-out" }]));
  await act(async () => listAgents(source, true));
  expect(screen.queryByRole("button", { name: "Spend" })).toBeNull();
  expect(resets()).toHaveLength(0);
  expect(spend).not.toHaveBeenCalled();
});

test.each(["refresh failed", "method error", "lost"] as const)(
  "a pending spend survives navigation and handles %s",
  async (kind) => {
    const source = sample();
    const pending = deferred<Outcome<AgentLimits>>();
    const spend = vi.spyOn(source, "spendReset").mockReturnValue(pending.promise);
    const read = vi.spyOn(source, "usageLimits");
    const { user } = renderApp({ source });
    await open();
    await user.click(resets()[0]!);
    await user.click(button("Spend"));
    expect(resets()).toHaveLength(2);
    for (const control of resets()) expect(control.disabled).toBe(true);
    await user.click(resets()[1]!);
    await act(async () => showSettingsPage("general"));
    await act(async () => showSettingsPage("usage"));
    expect(resets()[1]!.disabled).toBe(true);
    await act(async () =>
      pending.resolve(
        kind === "lost"
          ? failed("Timed out")
          : kind === "method error"
            ? failed("No resets left", "unsupported")
            : ok({ ...entry, state: "failed", limits: null, message: "Read failed", readAt: null }),
      ),
    );
    if (kind === "lost") {
      expect(page().getByText(/not known whether the reset was spent/)).toBeTruthy();
      expect(resets()).toHaveLength(0);
      read.mockResolvedValueOnce(readings({ readAt: Date.now() + 1 }));
      await user.click(button("Retry"));
      expect(read).toHaveBeenLastCalledWith({ refresh: true });
      expect(resets()).toHaveLength(2);
    } else if (kind === "method error") {
      expect(page().getByText("No resets left")).toBeTruthy();
      expect(resets()[0]!.disabled).toBe(false);
    } else {
      expect(
        page().getByText("One banked reset was spent, but the new reading failed."),
      ).toBeTruthy();
      expect(page().getByText("Read failed")).toBeTruthy();
      expect(resets()).toHaveLength(0);
    }
    expect(spend).toHaveBeenCalledTimes(1);
  },
);

test("each switch waits for its own directory value, supports both on, external changes and errors", async () => {
  const source = sample();
  const pending = deferred<Outcome<void>>();
  const write = vi.spyOn(source, "updateSettings").mockReturnValueOnce(pending.promise);
  const { user } = renderApp({ source });
  await open();
  const continuation = page().getByRole<HTMLButtonElement>("switch", {
    name: "Continue after the limit resets",
  });
  const snooze = page().getByRole<HTMLButtonElement>("switch", {
    name: "Snooze until the limit resets",
  });
  expect(continuation.getAttribute("aria-checked")).toBe("false");
  expect(snooze.getAttribute("aria-checked")).toBe("false");
  continuation.focus();
  await user.keyboard(" ");
  expect(continuation.getAttribute("aria-disabled")).toBe("true");
  expect(continuation.getAttribute("aria-checked")).toBe("false");
  await user.click(snooze);
  expect(snooze.getAttribute("aria-checked")).toBe("true");
  expect(write.mock.calls).toEqual([[{ continueAfterLimit: true }], [{ snoozeUntilLimit: true }]]);
  await act(async () => pending.resolve(failed("Write failed")));
  expect(page().getByText("Write failed")).toBeTruthy();
  await user.click(continuation);
  expect(continuation.getAttribute("aria-checked")).toBe("true");
  expect(snooze.getAttribute("aria-checked")).toBe("true");
  await act(async () => {
    await source.updateSettings({ snoozeUntilLimit: false });
  });
  expect(snooze.getAttribute("aria-checked")).toBe("false");
});

test("missing settings stay unavailable and the ten newest stops are ordered by whole id on ties", async () => {
  const sessions = Array.from({ length: 12 }, (_, i) =>
    session(String(i).padStart(2, "0"), { limitWait: wait, lastActivity: i === 11 ? T0 : 1 }),
  ).reverse();
  const source = createMockSource({
    projects: [project("p1")],
    sessions,
    settings: { ...sampleSettings, continueAfterLimit: undefined },
  });
  source.put({
    sessions: [session("archive", { limitWait: wait, archivedAt: T0, lastActivity: T0 + 1 })],
  });
  expect(source.getState()?.sessions.some((row) => row.id === "archive")).toBe(true);
  const { user } = renderApp({ source });
  await open();
  expect(
    page()
      .getByRole<HTMLButtonElement>("switch", { name: /Continue/ })
      .getAttribute("aria-disabled"),
  ).toBe("true");
  expect(page().getByText(/setting is unavailable/)).toBeTruthy();
  const stops = within(page().getByRole("region", { name: "Stopped sessions" }));
  expect(stops.getAllByRole("button", { name: /Session/ }).map((b) => b.textContent)).toEqual(
    ["11", "00", "01", "02", "03", "04", "05", "06", "07", "08"].map((id) => "Session " + id),
  );
  await user.click(button("Session 07"));
  expect(currentView(getHistory())).toEqual({ kind: "session", id: "07" });
  expect(screen.queryByRole("dialog", { name: "Usage" })).toBeNull();
});

test("a delayed refresh cannot restore a spent reset, even after a duplicate click", async () => {
  const source = sample();
  const read = vi.spyOn(source, "usageLimits");
  const spend = vi.spyOn(source, "spendReset");
  const { user } = renderApp({ source });
  await open();
  const pending = deferred<ReturnType<typeof readings>>();
  read.mockReturnValueOnce(pending.promise);
  await user.click(button("Refresh usage"));
  await user.click(button("Refresh usage"));
  expect(read).toHaveBeenCalledTimes(2);
  await user.click(resets()[1]!);
  const confirm = button("Spend");
  await act(async () => {
    fireEvent.click(confirm);
    fireEvent.click(confirm);
  });
  await act(async () => pending.resolve(readings()));
  expect(spend).toHaveBeenCalledTimes(1);
  expect(resets().map((b) => b.textContent)).toEqual([
    "Use banked reset (1)",
    "Use banked reset (1)",
  ]);
  expect(page().queryByText("Pro")).toBeNull();
});

test("a new reading retires an open confirmation, nullable figures stay unknown and the title is bounded", async () => {
  const source = sample();
  source.put({ sessions: [session("abc", { title: "t".repeat(201), limitWait: wait })] });
  const read = vi.spyOn(source, "usageLimits");
  const spend = vi.spyOn(source, "spendReset");
  const { user } = renderApp({ source });
  await open();
  expect(button("t".repeat(200) + "…")).toBeTruthy();
  await user.click(resets()[0]!);
  read.mockResolvedValueOnce(
    readings({ limits: { plan: null, banked: null, windows: [] }, readAt: null }),
  );
  await act(async () => {
    await usageOf(source).read(true);
  });
  expect(screen.queryByRole("button", { name: "Spend" })).toBeNull();
  expect(page().queryByText(/Read at/)).toBeNull();
  expect(page().queryByRole("progressbar")).toBeNull();
  expect(resets()).toHaveLength(0);
  expect(spend).not.toHaveBeenCalled();
});

test("a manual refresh during an opening read queues just one forced read, and late replies after closing are ignored", async () => {
  const source = sample();
  const initial = deferred<ReturnType<typeof readings>>();
  const late = deferred<ReturnType<typeof readings>>();
  const read = vi
    .spyOn(source, "usageLimits")
    .mockReturnValueOnce(initial.promise)
    .mockReturnValueOnce(late.promise);
  const { user } = renderApp({ source });
  await open();
  await user.click(button("Refresh usage"));
  await user.click(button("Refresh usage"));
  expect(read.mock.calls).toEqual([[{}]]);
  await act(async () => initial.resolve(readings()));
  expect(read.mock.calls).toEqual([[{}], [{ refresh: true }]]);
  await act(async () => closeSettings());
  await open();
  await act(async () => late.resolve(readings()));
  expect(page().getByText("Sample plan")).toBeTruthy();
  expect(page().queryByText("Pro")).toBeNull();
});

test("a cached forced refresh after a lost spend leaves the warning and no reset action", async () => {
  const source = sample();
  const cached = await source.usageLimits({});
  const consume = source.spendReset;
  vi.spyOn(source, "spendReset").mockImplementationOnce(async (params) => {
    await consume(params);
    return failed("Timeout");
  });
  const { user } = renderApp({ source });
  await open();
  await user.click(resets()[0]!);
  await user.click(button("Spend"));
  vi.spyOn(source, "usageLimits").mockResolvedValueOnce(cached);
  await user.click(button("Retry"));
  expect(page().getByText(/not known whether the reset was spent/)).toBeTruthy();
  expect(resets()).toHaveLength(0);
});

test.each(["refresh", "reopen"])(
  "a failed %s during a spend blocks sibling offers and keeps the spend result",
  async (mode) => {
    const other = agentWith("other", { limits: true, spendReset: true });
    const source = createAgentSource({ sessions: [], agents: [ready, other] });
    const read = vi
      .spyOn(source, "usageLimits")
      .mockResolvedValue(ok({ agents: [entry, { ...entry, agent: other.id }] }));
    const pending = deferred<Outcome<AgentLimits>>();
    vi.spyOn(source, "spendReset").mockReturnValueOnce(pending.promise);
    const { user } = renderApp({ source });
    await open();
    expect(resets()).toHaveLength(2);
    await user.click(resets()[0]!);
    await user.click(button("Spend"));
    read.mockResolvedValueOnce(failed("Busy"));
    if (mode === "refresh") await user.click(button("Refresh usage"));
    else {
      await act(async () => showSettingsPage("general"));
      await act(async () => showSettingsPage("usage"));
    }
    expect(page().getByText("Busy")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Use banked reset.*for other/ })).toBeNull();
    await act(async () =>
      pending.resolve(
        ok({ ...entry, limits: { ...entry.limits!, plan: "After spend", banked: 1 } }),
      ),
    );
    expect(page().getByText("After spend")).toBeTruthy();
    expect(page().getByText("Busy")).toBeTruthy();
    expect(resets().map((b) => b.textContent)).toEqual(["Use banked reset (1)"]);
    await user.click(button("Retry"));
    expect(read).toHaveBeenLastCalledWith({ refresh: true });
    expect(resets()).toHaveLength(2);
  },
);

test.each(["open", "spend"])(
  "a cleared wait invalidates the stopped session's %s action before rendering",
  async (action) => {
    const source = sample();
    const spend = vi.spyOn(source, "spendReset");
    const { user } = renderApp({ source });
    await open();
    if (action === "spend") await user.click(resets()[1]!);
    const control = button(action === "spend" ? "Spend" : "Session abc");
    await act(async () => {
      source.put({ sessions: [session("abc")] });
      fireEvent.click(control);
    });
    expect(spend).not.toHaveBeenCalled();
    expect(page().queryByRole("region", { name: "Stopped sessions" })).toBeNull();
  },
);

test("a replacement reading that still offers a reset retires the confirmation", async () => {
  const source = sample();
  const { user } = renderApp({ source });
  await open();
  await user.click(resets()[0]!);
  expect(button("Spend")).toBeTruthy();
  await act(async () => usageOf(source).read(true));
  expect(screen.queryByRole("button", { name: "Spend" })).toBeNull();
  expect(resets()).toHaveLength(2);
});

test("a different connection retires confirmation even with the same agent and reading", async () => {
  const usage = usageOf(sample());
  const close = usage.show(0);
  try {
    const reset = (connection: number) => (
      <ResetButton target={{ usage, name: "This computer", connection }} id={ready.id} />
    );
    const { rerender } = render(reset(0));
    fireEvent.click(await screen.findByRole("button", { name: /Use banked reset/ }));
    expect(button("Spend")).toBeTruthy();
    rerender(reset(1));
    expect(screen.queryByRole("button", { name: "Spend" })).toBeNull();
  } finally {
    close();
  }
});
