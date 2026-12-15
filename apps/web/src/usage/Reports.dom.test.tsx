import { mergedSource } from "../sessions/merged-source";
import { createMachinesStore } from "../machines/store";
import { fakeMachines, localSummary } from "../test/machines";
import type { SessionSource } from "../sessions/data";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi, onTestFinished } from "vite-plus/test";
import { currentView, getHistory } from "../history/history";
import { createWorkspace } from "../machines/workspace";
import { createMockSource, sampleSettings } from "../sessions/mock";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { openSettings } from "../shell/overlays";
import { createAgentSource, deferred } from "../test/agents";
import { renderApp } from "../test/app";
import { archivedEntity, flush, liveSource, restart, result } from "../test/server";
import { project, session, T0 } from "../test/sessions";
import { interval, type Report } from "./report";

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const tab = (name: string) => screen.getByRole("tab", { name });
const field = (name: string) =>
  screen.getByRole<HTMLInputElement>("textbox", { name: "Row 1 " + name });
const open = () => act(async () => openSettings("usage"));
const figures: Report["totals"] = {
  turns: 1,
  input: 10,
  output: 5,
  cacheRead: 5,
  cacheWrite: 0,
  cacheHitRate: null,
  priced: "estimated",
  reportedCostMicros: 0,
  estimatedCostMicros: 0,
  unpricedTokens: 4,
};
const page: Report = {
  totals: figures,
  rows: [{ ...figures, model: null, agent: "former" }],
  next: null,
  pricesAsOf: null,
  overridden: 0,
};
const sample = () => createMockSource({ projects: [project("p1")], sessions: [session("one")] });
const remoteId = "000000000001";
async function workspaceApp() {
  const workspace = createWorkspace({});
  const app = renderApp({ workspace });
  await screen.findByRole("button", { name: "Machines: all, 2 connected of 3" });
  const machine = workspace.source.forMachine!;
  return {
    ...app,
    workspace,
    local: machine("local"),
    remote: machine(remoteId),
    choose: (id: string | null) =>
      act(async () => {
        workspace.store.desktop.choose(id);
      }),
  };
}
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("keyboard filters coalesce to the newest query and refresh starts a new interval", async () => {
  const source = sample();
  const waiting = deferred<Outcome<Report>>();
  const read = vi.spyOn(source, "usageReport").mockReturnValueOnce(waiting.promise);
  const clock = vi.spyOn(Date, "now").mockReturnValue(T0);
  const { user } = renderApp({ source });
  await open();
  expect(read.mock.calls).toEqual([[{ ...interval(7, T0), by: "model", offset: 0 }]]);
  const range = screen.getByRole("radiogroup", { name: "Time range" });
  within(range).getByRole("radio", { name: "7 days" }).focus();
  await user.keyboard("{ArrowLeft}");
  expect(within(range).getByRole("radio", { name: "Today", checked: true })).toBeTruthy();
  tab("By model").focus();
  await user.keyboard("{ArrowRight}{Enter}");
  expect(screen.getByRole("tab", { name: "By project", selected: true })).toBeTruthy();
  screen.getByRole("combobox", { name: "Project" }).focus();
  await user.keyboard("{Enter}{ArrowDown}{Enter}");
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => waiting.resolve(failed("Obsolete")));
  expect(screen.queryByText("Obsolete")).toBeNull();
  expect(read.mock.calls[1]).toEqual([
    { ...interval(1, T0), by: "project", project: "p1", offset: 0 },
  ]);
  clock.mockReturnValue(T0 + 1000);
  await user.click(button("Refresh usage"));
  expect(read.mock.calls[2]?.[0].until).toBe(T0 + 1001);
});

test("independent pages retain whole totals, picker order and the frozen range on retry", async () => {
  const { local, remote, user } = await workspaceApp();
  const clock = vi.spyOn(Date, "now").mockReturnValue(T0);
  const a = vi
    .spyOn(local, "usageReport")
    .mockResolvedValueOnce(ok({ ...page, next: 100000 }))
    .mockResolvedValueOnce(failed("Page failed"))
    .mockResolvedValueOnce(
      ok({ ...page, rows: [{ ...figures, input: 100, model: "Largest", agent: "former" }] }),
    );
  const b = vi
    .spyOn(remote, "usageReport")
    .mockResolvedValueOnce(
      ok({
        ...page,
        pricesAsOf: "2026-01-01",
        overridden: 2,
        totals: { ...figures, priced: "reported", input: 20, reportedCostMicros: 20000 },
        next: 1,
      }),
    )
    .mockResolvedValueOnce(ok({ ...page, rows: [] }));
  await open();
  expect(a.mock.calls).toEqual(b.mock.calls);
  expect(screen.getByText(/Partial totals. Missing vps-eu/)).toBeTruthy();
  expect(screen.getByText("Total tokens 50")).toBeTruthy();
  expect(screen.getByText("Cache hit rate 25%")).toBeTruthy();
  expect(screen.getByText(/Mixed \$0.02 .*Est. \$0.00/)).toBeTruthy();
  expect(screen.getByText(/8 unpriced tokens/)).toBeTruthy();
  expect(screen.getByText(/Price table unknown/)).toBeTruthy();
  expect(screen.getByText(/Price table 2026-01-01 · 2 overrides/)).toBeTruthy();
  const rows = () =>
    screen
      .getAllByRole("row")
      .slice(1)
      .map((r) => r.textContent);
  expect(rows()).toEqual([
    expect.stringContaining("This computerformer · Unknown model"),
    expect.stringContaining("build-linuxformer · Unknown model"),
  ]);
  clock.mockReturnValue(T0 + 100000);
  await user.click(button("Show more"));
  expect(screen.getByText("Page failed")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  expect(rows()).toHaveLength(2);
  await user.click(button("Retry"));
  expect(a.mock.calls.slice(1)).toEqual(
    Array(2).fill([{ ...interval(7, T0), by: "model", offset: 100000 }]),
  );
  expect(b.mock.calls[1]?.[0].offset).toBe(1);
  expect(b).toHaveBeenCalledTimes(2);
  expect(rows()).toHaveLength(3);
  expect(rows()[0]).toContain("Largest");
  expect(screen.getByText("Total tokens 50")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
});

test("old servers, oversized replies and empty usage remain independent of plan readings", async () => {
  const source = sample();
  const { user } = renderApp({ source });
  vi.spyOn(source, "usageReport")
    .mockResolvedValueOnce(failed("Old", "unknown_method"))
    .mockResolvedValueOnce(ok({ ...page, totals: { ...figures, input: "1".repeat(65) } }))
    .mockResolvedValueOnce(ok({ ...page, rows: [], totals: { ...figures, turns: 0 } }));
  await open();
  expect(screen.getByText("This machine's server is too old for usage reports")).toBeTruthy();
  expect(screen.queryByText(/Total tokens/)).toBeNull();
  expect(screen.queryByText("Add override")).toBeNull();
  await user.click(button("Retry"));
  expect(screen.getByText(/unreadable usage report/)).toBeTruthy();
  await user.click(button("Retry"));
  expect(screen.getByText("No usage was reported in this time.")).toBeTruthy();
  expect(button("Add override")).toBeTruthy();
  expect(screen.getByText("Sample plan")).toBeTruthy();
});

test("archived rows share one lookup on demand and missing or failed sessions keep Settings open", async () => {
  const { source, fake } = await liveSource();
  const { user } = renderApp({ source });
  vi.spyOn(source, "usageReport")
    .mockResolvedValueOnce(ok(page))
    .mockResolvedValueOnce(
      ok({
        ...page,
        rows: [
          { ...figures, session: "gone", title: "", agent: "fake" },
          { ...figures, session: "old", title: "Archive", agent: "fake" },
        ],
      }),
    );
  await open();
  await user.click(tab("By session"));
  expect(fake.waiting()).not.toContain("sessions.get");
  const table = within(screen.getByRole("table"));
  const read = (name: string) => user.click(table.getByRole("button", { name }));
  await read("New session");
  await act(async () => {
    fake.replyTo("sessions.get", result({ epoch: "e1", sessions: [], missing: ["gone"] }));
    await flush();
  });
  expect(screen.getByText(/Could not open/)).toBeTruthy();
  await read("New session");
  await act(async () => {
    fake.replyTo("sessions.get", { outcome: "failure", reason: "timeout" });
    await flush();
  });
  expect(screen.getByText(/Could not open/)).toBeTruthy();
  const stop = source.showReference("old");
  await read("Archive");
  expect(fake.requests.filter((r) => r.method === "sessions.get").map((r) => r.params)).toEqual([
    { sessions: ["old"] },
  ]);
  await act(async () => {
    fake.replyTo(
      "sessions.get",
      result({ epoch: "e1", sessions: [archivedEntity("old", 2, 1)], missing: [] }),
    );
    await flush();
  });
  stop();
  expect(currentView(getHistory())).toEqual({ kind: "session", id: "old" });
  expect(screen.queryByRole("dialog", { name: "Usage" })).toBeNull();
  source.close();
});

test("price edits validate all fields, survive a failed save and follow the directory", async () => {
  const source = sample();
  const read = vi.spyOn(source, "usageReport");
  const waiting = deferred<Outcome<void>>();
  const save = vi.spyOn(source, "updateSettings").mockReturnValueOnce(waiting.promise);
  const { user } = renderApp({ source });
  await open();
  await user.click(button("Add override"));
  expect(button("Save").disabled).toBe(true);
  expect(field("Model").getAttribute("aria-describedby")).toBeTruthy();
  for (const [name, value] of Object.entries({
    Model: "Atlas",
    Input: "0",
    Output: "10000.000000",
    "Cache read": "0.000001",
    "Cache write": "3",
  }))
    fireEvent.change(field(name), { target: { value } });
  expect(field("Input").maxLength).toBe(12);
  await user.click(button("Save"));
  expect(button("Saving…").disabled).toBe(true);
  expect(save.mock.calls).toEqual([
    [
      {
        priceOverrides: [
          {
            agent: null,
            model: "Atlas",
            input: 0,
            output: 10000,
            cacheRead: 0.000001,
            cacheWrite: 3,
          },
        ],
      },
    ],
  ]);
  await act(async () => waiting.resolve(failed("Could not save prices")));
  expect(screen.getByText("Could not save prices")).toBeTruthy();
  expect(field("Model").value).toBe("Atlas");
  await user.click(button("Save"));
  expect(read).toHaveBeenCalledTimes(2);
  await act(async () => {
    await source.updateSettings({
      priceOverrides: [
        { agent: "former", model: "Updated", input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
      ],
    });
  });
  expect(field("Model").value).toBe("Updated");
  expect(screen.getByRole("combobox", { name: "Row 1 Agent" }).textContent).toContain("former");
  await user.click(button("Remove row 1"));
  await user.click(button("Save"));
  expect(save).toHaveBeenLastCalledWith({ priceOverrides: [] });
  expect(read).toHaveBeenCalledTimes(4);
});

test("a merged project uses its raw id and opens only the selected machine's session", async () => {
  const { local, remote, user, choose } = await workspaceApp();
  const a = vi.spyOn(local, "usageReport");
  const b = vi.spyOn(remote, "usageReport");
  await open();
  const select = () => screen.getByRole("combobox", { name: "Project" });
  await user.click(select());
  await user.click(await screen.findByRole("option", { name: "whaleshark · build-linux" }));
  expect(b.mock.calls.at(-1)?.[0].project).toBe("whaleshark");
  expect(a).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("button", { name: "Add override" })).toBeNull();
  await choose("local");
  expect(select().textContent).toContain("All projects");
  expect(a.mock.calls.at(-1)?.[0].project).toBeUndefined();
  await choose(remoteId);
  await user.click(tab("By session"));
  const target = remote
    .getState()!
    .sessions.find((s) => s.machine === remoteId && s.id.endsWith("/s01"))!;
  await user.click(within(screen.getByRole("table")).getByRole("button", { name: target.title }));
  expect(currentView(getHistory())).toEqual({ kind: "session", id: target.id });
});

test("changing machines retires an outstanding save and All machines hides the editor", async () => {
  const { local, remote, user, choose } = await workspaceApp();
  const waiting = deferred<Outcome<void>>();
  const save = vi.spyOn(local, "updateSettings").mockReturnValueOnce(waiting.promise);
  const other = vi.spyOn(remote, "updateSettings");
  await choose("local");
  await open();
  await user.click(button("Add override"));
  for (const [name, value] of Object.entries({
    Model: "Reef",
    Input: "0",
    Output: "1",
    "Cache read": "2",
    "Cache write": "3",
  }))
    fireEvent.change(field(name), { target: { value } });
  await user.click(button("Save"));
  await choose(remoteId);
  await user.click(button("Add override"));
  await act(async () => waiting.resolve(failed("Late failure")));
  expect(save).toHaveBeenCalledTimes(1);
  expect(other).not.toHaveBeenCalled();
  expect(field("Model").value).toBe("");
  expect(screen.queryByText("Late failure")).toBeNull();
  await choose(null);
  expect(screen.queryByRole("textbox", { name: "Row 1 Model" })).toBeNull();
});

test("a connection change and a directory price change supersede the pending report", async () => {
  const { source, fake } = await liveSource();
  const before = deferred<Outcome<Report>>();
  const read = vi
    .spyOn(source, "usageReport")
    .mockReturnValueOnce(before.promise)
    .mockResolvedValue(ok(page));
  renderApp({ source });
  await open();
  const priceOverrides = [
    { agent: "former", model: "Reef", input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
  ];
  const data = {
    defaultPermissionMode: "ask",
    defaultProjectTrust: "ask",
    priceOverrides,
  } as const;
  await act(async () => {
    fake.changed(1, "e1", 1, 2, [{ kind: "settings", id: "machine", seq: 2, data }]);
    await flush();
  });
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => before.resolve(failed("Old table")));
  expect(read).toHaveBeenCalledTimes(2);
  expect(field("Model").value).toBe("Reef");
  expect(screen.queryByText("Old table")).toBeNull();
  expect(screen.getByText("Cache hit rate Not available")).toBeTruthy();
  const next = deferred<Outcome<Report>>();
  read.mockReturnValueOnce(next.promise);
  await act(async () => {
    fireEvent.click(button("Refresh usage"));
  });
  await act(async () => {
    await restart(fake);
  });
  await act(async () => next.resolve(failed("Obsolete connection")));
  expect(screen.queryByText("Obsolete connection")).toBeNull();
  expect(read).toHaveBeenCalledTimes(4);
  source.close();
});

test("limit polling leaves the report alone and a full final page stops with a warning", async () => {
  vi.useFakeTimers({ now: T0 });
  const source = sample();
  const limits = vi.spyOn(source, "usageLimits");
  const read = vi
    .spyOn(source, "usageReport")
    .mockResolvedValueOnce(ok({ ...page, next: 100000 }))
    .mockResolvedValueOnce(
      ok({
        ...page,
        rows: Array.from({ length: 200 }, (_, i) => ({
          ...figures,
          agent: "former",
          model: String(i),
        })),
      }),
    );
  renderApp({ source });
  await open();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10000);
  });
  expect(limits).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => {
    fireEvent.click(button("Show more"));
  });
  expect(screen.getByText(/More rows may exist/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  expect(read.mock.calls[1]?.[0].offset).toBe(100000);
});

test("a stale Save cannot cross a filter change before React updates", async () => {
  const { local, choose, user, workspace } = await workspaceApp();
  await choose("local");
  await open();
  const save = vi.spyOn(local, "updateSettings");
  await user.click(button("Add override"));
  for (const [name, value] of Object.entries({
    Model: "Reef",
    Input: "0",
    Output: "1",
    "Cache read": "2",
    "Cache write": "3",
  }))
    fireEvent.change(field(name), { target: { value } });
  const submit = button("Save");
  expect(submit.disabled).toBe(false);
  await act(async () => {
    workspace.store.desktop.choose(remoteId);
    fireEvent.click(submit);
  });
  expect(save).not.toHaveBeenCalled();
});

const override = { agent: null, model: "Reef", input: 1, output: 2, cacheRead: 3, cacheWrite: 4 };
async function mergedApp(part: SessionSource) {
  const machines = fakeMachines([{ ...localSummary(), selection: 1 }]);
  const store = createMachinesStore(machines.part);
  const merged = mergedSource(store, () => part);
  const stop = store.start();
  await Promise.resolve();
  const app = renderApp({ source: merged.root });
  onTestFinished(() => {
    app.unmount();
    stop();
    merged.close();
  });
  return merged.forMachine("local");
}

async function addPrice() {
  await act(async () => {
    fireEvent.click(button("Add override"));
  });
  for (const [name, value] of Object.entries({
    Model: "Reef",
    Input: "0",
    Output: "1",
    "Cache read": "2",
    "Cache write": "3",
  }))
    fireEvent.change(field(name), { target: { value } });
  return button("Save");
}

test("the first click opens an archived session through the merged directory", async () => {
  const { source, fake } = await liveSource();
  vi.spyOn(source, "usageReport")
    .mockResolvedValueOnce(ok(page))
    .mockResolvedValueOnce(
      ok({ ...page, rows: [{ ...figures, session: "old", title: "Old session", agent: "fake" }] }),
    );
  await mergedApp(source);
  await open();
  await act(async () => {
    fireEvent.click(tab("By session"));
  });
  await act(async () => {
    fireEvent.click(button("Old session"));
  });
  expect(fake.waiting()).toContain("sessions.get");
  await act(async () => {
    fake.replyTo(
      "sessions.get",
      result({ epoch: "e1", sessions: [archivedEntity("old", 2, 1)], missing: [] }),
    );
    await flush();
  });
  expect(currentView(getHistory())).toEqual({ kind: "session", id: "local/old" });
  expect(screen.queryByRole("dialog", { name: "Usage" })).toBeNull();
});

test.each(["prices", "connection"] as const)(
  "Save checks the underlying %s before merged publication",
  async (kind) => {
    vi.useFakeTimers({ now: T0 });
    const part = createAgentSource({ sessions: [] });
    const view = await mergedApp(part);
    await open();
    const save = await addPrice();
    expect(save.disabled).toBe(false);
    if (kind === "connection") part.reconnect();
    else await part.updateSettings({ priceOverrides: [override] });
    const write = vi.spyOn(part, "updateSettings");
    expect(view.getState()?.settings?.priceOverrides).toBeUndefined();
    await act(async () => {
      fireEvent.click(save);
    });
    expect(write).not.toHaveBeenCalled();
  },
);

test.each(["prices", "connection"] as const)(
  "a stale button checks the latest standalone %s before sending",
  async (kind) => {
    const part = createAgentSource({ sessions: [] });
    renderApp({ source: part });
    await open();
    const submit = await addPrice();
    const write = vi.spyOn(part, "updateSettings");
    await act(async () => {
      if (kind === "connection") part.reconnect();
      else void part.updateSettings({ priceOverrides: [override] });
      write.mockClear();
      fireEvent.click(submit);
    });
    expect(write).not.toHaveBeenCalled();
  },
);

test("a pending price save blocks a second submission after switching away and back", async () => {
  const { local, choose } = await workspaceApp();
  const pending = deferred<Outcome<void>>();
  const write = vi.spyOn(local, "updateSettings").mockReturnValue(pending.promise);
  await choose("local");
  await open();
  const save = await addPrice();
  await act(async () => {
    fireEvent.click(save);
  });
  await choose(remoteId);
  expect(button("Add override").disabled).toBe(false);
  await choose("local");
  if (!button("Add override").disabled) {
    const second = await addPrice();
    await act(async () => {
      fireEvent.click(second);
    });
  }
  expect(write).toHaveBeenCalledTimes(1);
  expect(button("Saving…").disabled).toBe(true);
  await act(async () => pending.resolve(ok(undefined)));
  expect(button("Add override").disabled).toBe(false);
});

test.each(["prices", "connection"] as const)(
  "old report rows stay hidden while merged %s publication is pending",
  async (kind) => {
    vi.useFakeTimers({ now: T0 });
    const part = createAgentSource({ sessions: [] });
    const pending = deferred<Outcome<Report>>();
    const read = vi
      .spyOn(part, "usageReport")
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(
        ok({ ...page, rows: [{ ...figures, model: "Fresh", agent: "former" }] }),
      );
    await mergedApp(part);
    await open();
    if (kind === "connection") part.reconnect();
    else await part.updateSettings({ priceOverrides: [override] });
    await act(async () => pending.resolve(ok(page)));
    expect(screen.queryByText(/former · Unknown model/)).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/former · Fresh/)).toBeTruthy();
  },
);

test("a blank report failure offers a readable retry", async () => {
  const source = sample();
  vi.spyOn(source, "usageReport")
    .mockResolvedValueOnce(failed("", "timed_out"))
    .mockResolvedValueOnce(ok(page));
  renderApp({ source });
  await open();
  expect(screen.getByText("Could not read the usage report.")).toBeTruthy();
  await act(async () => {
    fireEvent.click(button("Retry"));
  });
  expect(screen.getByText("Total tokens 20")).toBeTruthy();
});

test("a report refreshes on reconnect even with unchanged prices and filter", async () => {
  const source = createAgentSource({ sessions: [] });
  const read = vi.spyOn(source, "usageReport");
  renderApp({ source });
  await open();
  await act(async () => source.reconnect());
  expect(read).toHaveBeenCalledTimes(2);
});

test("rows differing by one token above the safe integer limit sort exactly", async () => {
  const source = sample();
  vi.spyOn(source, "usageReport").mockResolvedValue(
    ok({
      ...page,
      rows: ["9007199254740994", "9007199254740995"].map((input, i) => ({
        ...figures,
        input,
        agent: "former",
        model: String(i),
      })),
    }),
  );
  renderApp({ source });
  await open();
  expect(screen.getAllByRole("row")[1]?.textContent).toContain("former · 1");
});

test("reports work when the server has no plan limits method", async () => {
  const source = sample();
  vi.spyOn(source, "usageLimits").mockResolvedValue(failed("old", "unknown_method"));
  renderApp({ source });
  await open();
  expect(screen.getByText(/too old for plan limits/)).toBeTruthy();
  expect(screen.getByText("Total tokens 134,000")).toBeTruthy();
  expect(button("Add override")).toBeTruthy();
});

test("an empty agent list still shows reported agent ids and allows general prices", async () => {
  const source = createAgentSource({ sessions: [], agents: [] });
  vi.spyOn(source, "usageReport").mockResolvedValue(ok(page));
  renderApp({ source });
  await open();
  expect(screen.queryByText("No agents are listed.")).toBeNull();
  expect(screen.getByText("former · Unknown model")).toBeTruthy();
  expect((await addPrice()).disabled).toBe(false);
});

test("the editor cannot add a 201st price", async () => {
  const priceOverrides = Array.from({ length: 200 }, (_, i) => ({ ...override, model: "m" + i }));
  const source = createMockSource({
    projects: [],
    sessions: [],
    settings: { ...sampleSettings, priceOverrides },
  });
  renderApp({ source });
  await open();
  expect(screen.getByLabelText("Row 200 Model")).toBeTruthy();
  expect(screen.getByText("Add override").closest("button")?.disabled).toBe(true);
});

test("a report waits for current prices before scanning a merged machine", async () => {
  vi.useFakeTimers({ now: T0 });
  const part = createAgentSource({ sessions: [] });
  const read = vi.spyOn(part, "usageReport");
  await mergedApp(part);
  await part.updateSettings({ priceOverrides: [override] });
  await open();
  expect(read).not.toHaveBeenCalled();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
  expect(read).toHaveBeenCalledTimes(1);
  expect(field("Model").value).toBe("Reef");
});
