import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { Profiler } from "react";
import { expect, test, vi } from "vite-plus/test";
import { failed, ok, SourceProvider, type Outcome } from "../sessions";
import { createMockSource, sampleSettings } from "../test/app";
import { deferred } from "../test/agents";
import { setupUser } from "../test/fast-clock";
import { day, hour, minute, T0 } from "../test/sessions";
import { computer, emptyReport, openUsage, pass, summary, together } from "./test-usage";
import type { Report } from "./report";
import { UsageWorkspace } from "./UsageWorkspace";

const answer = () => deferred<Outcome<Report>>();
const click = (text: string) => fireEvent.click(screen.getByText(text));
const refresh = () => fireEvent.click(screen.getByRole("button", { name: "Refresh usage" }));

function reportAt(model: string, cost: number, size = 7, index = size - 1): Report {
  const values = Array<[number, number]>(size).fill([0, 0]);
  values[index] = [50, cost * 1_000_000];
  return { ...summary(model, cost), trend: [{ agent: "codex", values }] };
}

test("a late answer for an abandoned period cannot replace a newer reading or fill the cache", async () => {
  const source = computer();
  const old = answer(),
    week = answer(),
    month = answer();
  const request = vi
    .spyOn(source, "usageReport")
    .mockResolvedValueOnce(ok(summary("Week")))
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(week.promise)
    .mockReturnValueOnce(month.promise);
  openUsage(source);
  await screen.findByText("Week");
  click("30d");
  expect(screen.getByText("Week").closest("[aria-busy]")).toBeTruthy();
  click("7d");
  expect(screen.getByText("Week")).toBeTruthy();
  await act(async () => week.resolve(ok(summary("New week"))));
  expect(screen.getByText("New week")).toBeTruthy();
  await act(async () => old.resolve(ok(summary("Old month"))));
  expect(screen.queryByText("Old month")).toBeNull();
  click("30d");
  expect(screen.queryByText("Old month")).toBeNull();
  await act(async () => month.resolve(ok(summary("New month"))));
  expect(screen.getByText("New month")).toBeTruthy();
  expect(request.mock.calls.map(([query]) => query.buckets?.length)).toEqual([7, 30, 7, 30]);
});

test.each([
  [7, day],
  [24, hour],
  [24, hour + 5 * minute],
] as const)(
  "the %i chart buckets keep their dates when one computer refreshes %i ms later",
  async (size, elapsed) => {
    vi.useFakeTimers({ now: T0 });
    const history = (cost: number) => reportAt("Reef", cost, size);
    const coast = computer(),
      bay = computer();
    const slow = vi.spyOn(coast, "usageReport").mockResolvedValue(ok(history(2)));
    const fast = vi.spyOn(bay, "usageReport").mockResolvedValue(ok(history(1)));
    const { source } = together({ Coast: coast, Bay: bay });
    const first = openUsage(source);
    if (size === 24) click("24h");
    await pass(0);
    const late = answer();
    slow.mockReturnValue(late.promise);
    fast.mockResolvedValue(ok(history(4)));
    vi.setSystemTime(T0 + elapsed);
    if (size === 24) refresh();
    else {
      first.unmount();
      openUsage(source);
    }
    const chart = screen.getByRole("slider");
    const point = () => chart.getAttribute("aria-valuetext");
    const previous = point()!.split(": Codex")[0]!;
    expect(point()).toMatch(/Codex \$3$/);
    await pass(0);
    expect(point()).toMatch(/Codex \$4$/);
    expect(point()).not.toContain(previous);
    fireEvent.keyDown(chart, { key: "ArrowLeft" });
    expect(point()).toMatch(/Codex \$2$/);
    click("Tokens");
    expect(point()).toMatch(/Codex 50$/);
    click("Cost");
    await act(async () => late.resolve(ok(history(3))));
    expect(point()).toMatch(/Codex \$0$/);
    fireEvent.keyDown(chart, { key: "End" });
    expect(point()).toMatch(/Codex \$7$/);
  },
);

test("computers share a rolling day across a refresh even if one keeps reading history", async () => {
  vi.useFakeTimers({ now: T0 });
  const coast = computer(),
    bay = computer();
  const steady = vi.spyOn(coast, "usageReport").mockImplementation(async ({ buckets }) => {
    if (buckets?.length === 24) vi.setSystemTime(Date.now() + 1);
    return ok(reportAt("Coast", 2, buckets?.length, 0));
  });
  const scan = vi.spyOn(bay, "usageReport").mockResolvedValue(ok(summary("Week")));
  const { source } = together({ Coast: coast, Bay: bay });
  openUsage(source);
  await pass(0);
  scan
    .mockResolvedValueOnce(ok({ ...reportAt("Bay", 1, 24), scanning: true }))
    .mockResolvedValue(ok(reportAt("Bay", 4, 24)));
  click("24h");
  await pass(0);
  const cost = () => screen.getByText("Reported cost").nextElementSibling?.textContent;
  expect(cost()).toBe("$3.00");
  await pass(1500);
  expect(cost()).toBe("$6.00");
  expect(screen.getByRole("article", { name: "Totals" })).toBeTruthy();
  expect(steady).toHaveBeenCalledTimes(2);
  const first = steady.mock.calls[1]![0];
  await pass(5 * minute);
  const latest = steady.mock.calls.at(-1)![0];
  expect(latest.since).toBeGreaterThan(first.since);
  expect(scan.mock.calls.at(-1)![0].buckets).toEqual(latest.buckets);
  expect(cost()).toBe("$6.00");
});

test.each([
  ["the next day", day, reportAt("Expired", 2, 7, 0)],
  ["a week later", 7 * day, reportAt("Expired", 2)],
  ["without dated history", day, summary("Expired", 2)],
  ["partway through the first hour", 20 * minute, reportAt("Expired", 2, 24, 0)],
  ["partway through the second hour", hour + 20 * minute, reportAt("Expired", 2, 24, 1)],
] as const)(
  "expired usage leaves the chart, totals and breakdown together %s",
  async (_, elapsed, saved) => {
    vi.useFakeTimers({ now: T0 });
    const bay = computer(),
      coast = computer();
    const size = saved.trend?.[0]?.values.length ?? 7;
    const slow = vi.spyOn(coast, "usageReport").mockResolvedValue(ok(saved));
    const fast = vi.spyOn(bay, "usageReport").mockResolvedValue(ok(reportAt("Bay", 1, size)));
    const { source } = together({ Coast: coast, Bay: bay });
    const first = openUsage(source);
    if (size === 24) click("24h");
    await pass(0);
    const late = answer();
    slow.mockReturnValueOnce(late.promise).mockResolvedValue(ok(reportAt("Complete", 3, size)));
    fast.mockResolvedValue(ok(reportAt("Bay", 4, size)));
    vi.setSystemTime(T0 + elapsed);
    if (size === 24) refresh();
    else {
      first.unmount();
      openUsage(source);
    }
    const cost = () => screen.getByText("Reported cost").nextElementSibling?.textContent;
    expect(cost()).toBe("$3.00");
    await pass(0);
    expect(cost()).toBe("$4.00");
    expect(screen.queryByText("Expired")).toBeNull();
    expect(screen.getByText("1 session")).toBeTruthy();
    expect(screen.getByText(/Reading usage on Coast/)).toBeTruthy();
    click("Tokens");
    expect(screen.getByText("Tokens processed").nextElementSibling?.textContent).toBe("50");
    const chart = screen.getByRole("slider");
    expect(chart.getAttribute("aria-valuetext")).toMatch(/Codex 50$/);
    fireEvent.keyDown(chart, { key: "Home" });
    expect(chart.getAttribute("aria-valuetext")).toMatch(/Codex 0$/);
    await act(async () =>
      late.resolve(ok({ ...reportAt("New", 3, size), scanning: true, next: 200 })),
    );
    expect(screen.queryByText("Expired")).toBeNull();
    expect(screen.getByText("New")).toBeTruthy();
    expect(screen.getByText("Tokens processed").nextElementSibling?.textContent).toBe("100");
    await pass(1500);
    expect(screen.getByText("Complete")).toBeTruthy();
    expect(screen.getByRole("article", { name: "Totals" })).toBeTruthy();
  },
);

test("a paginated scan updates the totals and chart while the previous rows stay in place", async () => {
  vi.useFakeTimers();
  const source = computer();
  const last = answer();
  vi.spyOn(source, "usageReport")
    .mockResolvedValueOnce(ok(reportAt("Saved", 1)))
    .mockResolvedValueOnce(
      ok({ ...reportAt("Scanning", 4), sessions: 201, next: 200, scanning: true }),
    )
    .mockResolvedValueOnce(ok({ ...reportAt("New first page", 5), sessions: 202, next: 200 }))
    .mockReturnValueOnce(last.promise);
  const first = openUsage(source);
  await pass(0);
  first.unmount();
  openUsage(source);
  const row = screen.getByText("Saved");
  const cost = () => screen.getByText("Reported cost").nextElementSibling?.textContent;
  const point = () => screen.getByRole("slider").getAttribute("aria-valuetext");
  await pass(0);
  expect(cost()).toBe("$4.00");
  expect(screen.getByText("201 sessions")).toBeTruthy();
  expect(point()).toMatch(/Codex \$4$/);
  expect(screen.getByText("Saved")).toBe(row);
  expect(screen.getByText(/previous breakdown/)).toBeTruthy();
  await pass(1500);
  expect(cost()).toBe("$5.00");
  expect(screen.getByText("202 sessions")).toBeTruthy();
  expect(point()).toMatch(/Codex \$5$/);
  expect(screen.getByText("Saved")).toBe(row);
  await act(async () => last.resolve(ok(summary("Last page"))));
  expect(screen.queryByText("Saved")).toBeNull();
  expect(screen.queryByText(/previous breakdown/)).toBeNull();
  expect(screen.getByText("New first page")).toBeTruthy();
  expect(screen.getByText("Last page")).toBeTruthy();
});

test("a scan with new prices never brings back rows priced by the old table", async () => {
  vi.useFakeTimers();
  const source = computer();
  vi.spyOn(source, "usageReport")
    .mockResolvedValueOnce(ok({ ...summary("Old prices"), pricesAsOf: "2026-01-01" }))
    .mockResolvedValueOnce(
      ok({ ...summary("Repriced"), pricesAsOf: "2026-01-02", next: 200, scanning: true }),
    );
  openUsage(source);
  await pass(0);
  refresh();
  await pass(0);
  expect(screen.queryByText("Old prices")).toBeNull();
  expect(screen.getByText("Repriced")).toBeTruthy();
});

test("a scanning computer contributes now, polls alone and leaves the other computer's error visible", async () => {
  vi.useFakeTimers();
  const quick = computer(),
    scan = computer(),
    lost = computer();
  const completed = answer();
  const steady = vi.spyOn(quick, "usageReport").mockResolvedValue(ok(summary("Reef")));
  const reading = vi
    .spyOn(scan, "usageReport")
    .mockResolvedValueOnce(ok({ ...summary("Tide", 3), scanning: true, next: 200 }))
    .mockReturnValueOnce(completed.promise);
  vi.spyOn(lost, "usageReport").mockResolvedValue(failed("Could not read the disk."));
  const { source } = together({ Bay: quick, Coast: scan, Deep: lost });
  openUsage(source);
  await pass(0);
  expect(screen.getByText("Reef")).toBeTruthy();
  expect(screen.getByText("Tide")).toBeTruthy();
  expect(screen.getByText("$4.00")).toBeTruthy();
  expect(screen.getByText("Figures so far. Reading history on Coast…")).toBeTruthy();
  expect(screen.getByText("Tokens processed so far")).toBeTruthy();
  expect(screen.queryByText("Total tokens processed")).toBeNull();
  expect(screen.getByRole("alert").textContent).toBe("Deep · Could not read the disk.");
  expect(screen.queryByText("No usage in this period")).toBeNull();
  await pass(1499);
  expect(reading).toHaveBeenCalledTimes(1);
  await pass(1);
  expect(reading).toHaveBeenCalledTimes(2);
  expect(reading.mock.calls[1]![0].offset).toBeUndefined();
  expect(steady).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Tide")).toBeTruthy();
  await act(async () => completed.resolve(ok(summary("Tide", 6))));
  expect(screen.getByText("$7.00")).toBeTruthy();
  expect(screen.queryByText(/Reading history/)).toBeNull();
  expect(screen.getByRole("alert").textContent).toContain("Deep");
  expect(screen.getByRole("article", { name: "Totals so far" })).toBeTruthy();
});

test("an empty scan waits for the result before saying there is no usage", async () => {
  vi.useFakeTimers();
  const source = computer();
  const empty = emptyReport();
  vi.spyOn(source, "usageReport")
    .mockResolvedValueOnce(ok({ ...empty, scanning: true }))
    .mockResolvedValueOnce(ok(empty));
  openUsage(source);
  await pass(0);
  expect(screen.getByText("Reading history…")).toBeTruthy();
  expect(screen.queryByText("No usage in this period")).toBeNull();
  await pass(1500);
  expect(screen.getByText("No usage in this period")).toBeTruthy();
});

test("one progress line distinguishes a scan from an unanswered computer", async () => {
  const bay = computer(),
    coast = computer();
  const pending = answer();
  vi.spyOn(bay, "usageReport").mockResolvedValue(ok({ ...summary("Reef"), scanning: true }));
  vi.spyOn(coast, "usageReport").mockReturnValue(pending.promise);
  const { source } = together({ Bay: bay, Coast: coast });
  openUsage(source);
  await screen.findByText("Reef");
  const progress = screen.getByText("Figures so far. Reading history on Bay and usage on Coast…");
  expect(progress.getAttribute("role")).toBe("status");
  await act(async () => pending.resolve(ok(summary("Shore"))));
  expect(screen.getByText("Figures so far. Reading history on Bay…")).toBe(progress);
  expect(screen.getByText("Shore")).toBeTruthy();
});

test("an empty period stays visible during an automatic refresh and on reopening", async () => {
  vi.useFakeTimers();
  const source = computer();
  const late = answer();
  vi.spyOn(source, "usageReport")
    .mockResolvedValueOnce(ok(emptyReport()))
    .mockReturnValue(late.promise);
  const first = openUsage(source);
  await pass(0);
  const message = screen.getByText("No usage in this period");
  await pass(5 * minute);
  expect(screen.getByText("Reading usage…")).toBeTruthy();
  expect(screen.queryByText("No usage in this period")).toBe(message);
  first.unmount();
  openUsage(source);
  expect(screen.queryByText("No usage in this period")).toBeTruthy();
  await act(async () => late.resolve(ok(summary("New use"))));
  expect(screen.getByText("New use")).toBeTruthy();
});

test("an empty remembered period shows its first new page without waiting for the second", async () => {
  vi.useFakeTimers();
  const source = computer();
  const later = answer();
  vi.spyOn(source, "usageReport")
    .mockResolvedValueOnce(ok(emptyReport()))
    .mockResolvedValueOnce(ok({ ...summary("First"), next: 200 }))
    .mockReturnValueOnce(later.promise);
  const first = openUsage(source);
  await pass(0);
  expect(screen.getByText("No usage in this period")).toBeTruthy();
  first.unmount();
  openUsage(source);
  expect(screen.queryByText("No usage in this period")).toBeTruthy();
  await pass(0);
  expect(screen.queryByText("First")).toBeTruthy();
  expect(screen.getByText("1 session")).toBeTruthy();
  await act(async () => later.resolve(ok(summary("Second"))));
  expect(screen.getByText("Second")).toBeTruthy();
});

test("the first page shows the figures while the rest of the breakdown is in flight", async () => {
  const source = computer();
  const next = answer();
  vi.spyOn(source, "usageReport")
    .mockResolvedValueOnce(ok({ ...summary("First"), next: 200 }))
    .mockReturnValueOnce(next.promise);
  openUsage(source);
  const first = await screen.findByText("First");
  expect(screen.getByText(/Figures so far/)).toBeTruthy();
  expect(screen.getByText("1 session")).toBeTruthy();
  await act(async () => next.resolve(ok(summary("Second"))));
  expect(screen.getByText("First")).toBe(first);
  expect(screen.getByText("Second")).toBeTruthy();
  expect(screen.getByText("1 session")).toBeTruthy();
  expect(screen.queryByText(/Figures so far/)).toBeNull();
});

test("a scan starting on page two keeps the chart and both pages visible and remembered", async () => {
  vi.useFakeTimers();
  const source = computer();
  const second = answer();
  const read = vi
    .spyOn(source, "usageReport")
    .mockResolvedValueOnce(ok({ ...reportAt("First page", 4), next: 200 }))
    .mockReturnValueOnce(second.promise)
    .mockResolvedValueOnce(ok({ ...reportAt("New scan", 5), scanning: true, next: 200 }))
    .mockResolvedValueOnce(ok(reportAt("Finished", 6)));
  const first = openUsage(source);
  await pass(0);
  const chart = screen.getByRole("slider");
  const row = screen.getByText("First page");
  await act(async () =>
    second.resolve(ok({ ...summary("Second page", 4), scanning: true, next: 400 })),
  );
  expect(screen.queryByRole("slider")).toBe(chart);
  expect(screen.getByText("First page")).toBe(row);
  expect(screen.getByText("Second page")).toBeTruthy();
  expect(screen.getByText(/Reading history/)).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(2);
  first.unmount();
  openUsage(source);
  expect(screen.getByRole("slider")).toBeTruthy();
  expect(screen.getByText("First page")).toBeTruthy();
  expect(screen.getByText("Second page")).toBeTruthy();
  await pass(0);
  await pass(1500);
  expect(read.mock.calls.map(([query]) => query.offset)).toEqual([
    undefined,
    200,
    undefined,
    undefined,
  ]);
  expect(screen.getByText("Finished")).toBeTruthy();
  expect(screen.queryByText(/Reading history/)).toBeNull();
});

test("every page already shown is in the first commit after leaving midway through a report", async () => {
  const source = computer();
  const old = answer(),
    latest = answer();
  vi.spyOn(source, "usageReport")
    .mockResolvedValueOnce(ok({ ...summary("First page"), next: 200 }))
    .mockResolvedValueOnce(ok({ ...summary("Second page"), next: 400 }))
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(latest.promise);
  const first = openUsage(source);
  await screen.findByText("Second page");
  first.unmount();
  const frames: boolean[] = [];
  render(
    <SourceProvider source={source}>
      <Profiler
        id="usage"
        onRender={() => {
          frames.push(!!screen.queryByText("First page") && !!screen.queryByText("Second page"));
        }}
      >
        <UsageWorkspace />
      </Profiler>
    </SourceProvider>,
  );
  expect(frames[0]).toBe(true);
  expect(screen.getByRole("article", { name: "Totals so far" })).toBeTruthy();
  await act(async () => old.resolve(ok(summary("Late third page"))));
  expect(screen.queryByText("Late third page")).toBeNull();
  await act(async () => latest.resolve(ok(summary("Fresh report"))));
  expect(screen.getByText("Fresh report")).toBeTruthy();
  expect(screen.queryByText("First page")).toBeNull();
});

test("removing a computer during a refresh drops its contribution, including on re-adding it", async () => {
  const first = computer(),
    second = computer();
  const removed = answer(),
    back = answer();
  vi.spyOn(first, "usageReport").mockResolvedValue(ok(summary("Still here")));
  vi.spyOn(second, "usageReport")
    .mockResolvedValueOnce(ok(summary("Before", 4)))
    .mockReturnValueOnce(removed.promise)
    .mockReturnValueOnce(back.promise);
  const { source, machines, change } = together({ Bay: first, Coast: second });
  openUsage(source);
  await screen.findByText("$5.00");
  await act(async () => {
    refresh();
  });
  expect(screen.getByText("Before")).toBeTruthy();
  await act(async () => change([machines[0]!]));
  expect(screen.queryByText("Before")).toBeNull();
  expect(screen.getByText("Still here")).toBeTruthy();
  await act(async () => removed.resolve(ok(summary("Gone"))));
  act(() => change(machines));
  expect(screen.queryByText("Before")).toBeNull();
  expect(screen.queryByText("Gone")).toBeNull();
  await act(async () => back.resolve(ok(summary("After", 2))));
  expect(screen.getByText("$3.00")).toBeTruthy();
});

test("when one computer leaves, a pending page on another finishes without starting over", async () => {
  const bay = computer(),
    coast = computer();
  const more = answer(),
    removed = answer();
  const read = vi
    .spyOn(bay, "usageReport")
    .mockResolvedValueOnce(ok({ ...summary("Page one"), next: 200 }))
    .mockReturnValueOnce(more.promise);
  vi.spyOn(coast, "usageReport").mockReturnValue(removed.promise);
  const { source, machines, change } = together({ Bay: bay, Coast: coast });
  openUsage(source);
  const row = await screen.findByText("Page one");
  act(() => change([machines[0]!]));
  expect(screen.getByText("Page one")).toBe(row);
  expect(read).toHaveBeenCalledTimes(2);
  await act(async () => more.resolve(ok(summary("Page two"))));
  await act(async () => removed.resolve(ok(summary("Gone"))));
  expect(screen.getByText("Page one")).toBe(row);
  expect(screen.getByText("Page two")).toBeTruthy();
  expect(screen.queryByText("Gone")).toBeNull();
  expect(screen.getByRole("article", { name: "Totals" })).toBeTruthy();
});

test("a different server on the same connection cannot inherit the figures", async () => {
  const bay = computer();
  const another = answer();
  vi.spyOn(bay, "usageReport")
    .mockResolvedValueOnce(ok(summary("Old server")))
    .mockReturnValueOnce(another.promise);
  const { source, machines, change } = together({ Bay: bay });
  openUsage(source);
  await screen.findByText("Old server");
  act(() => change([{ ...machines[0]!, serverId: "second" }]));
  expect(screen.queryByText("Old server")).toBeNull();
  await act(async () => another.resolve(ok(summary("New server"))));
  expect(screen.getByText("New server")).toBeTruthy();
});

test("choosing one computer refreshes its remembered answer and removing it restores the others", async () => {
  const bay = computer(),
    coast = computer();
  const current = answer(),
    later = answer();
  const user = setupUser();
  const read = vi
    .spyOn(bay, "usageReport")
    .mockResolvedValueOnce(ok(summary("Reef")))
    .mockReturnValueOnce(current.promise);
  vi.spyOn(coast, "usageReport")
    .mockResolvedValueOnce(ok(summary("Shore")))
    .mockReturnValueOnce(later.promise);
  const { source, machines, change } = together({ Bay: bay, Coast: coast });
  openUsage(source);
  await screen.findByText("Shore");
  await user.click(screen.getByRole("combobox", { name: "Usage connection" }));
  await user.click(await screen.findByRole("option", { name: "Bay" }));
  expect(screen.queryByText("Shore")).toBeNull();
  expect(screen.getByText("Reef")).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(2);
  act(() => change([machines[1]!]));
  expect(screen.getByRole("combobox", { name: "Usage connection" }).textContent).toContain(
    "All connections",
  );
  expect(screen.getByText("Shore")).toBeTruthy();
  expect(screen.queryByText("Reef")).toBeNull();
  await act(async () => current.resolve(ok(summary("Gone"))));
  await act(async () => later.resolve(ok(summary("New shore"))));
  expect(screen.queryByText("Gone")).toBeNull();
  expect(screen.getByText("New shore")).toBeTruthy();
});

test("choosing Don’t allow removes a remembered report before the replacement arrives", async () => {
  const source = createMockSource(
    { projects: [], sessions: [], settings: { ...sampleSettings, usageSources: {} } },
    { usageSources: [{ agent: "codex", name: "Codex", limits: true, history: true }] },
  );
  const old = answer(),
    current = answer();
  vi.spyOn(source, "usageReport")
    .mockResolvedValueOnce(ok(summary("Remembered")))
    .mockReturnValueOnce(old.promise)
    .mockReturnValue(current.promise);
  const first = openUsage(source);
  await screen.findByText("Remembered");
  first.unmount();
  openUsage(source);
  expect(screen.getByText("Remembered")).toBeTruthy();
  const refuse = screen.getByRole("button", { name: "Don’t allow" });
  await act(async () => {
    fireEvent.click(refuse);
  });
  expect(source.getState()?.settings?.usageSources).toEqual({ codex: false });
  expect(screen.queryByText("Remembered")).toBeNull();
  await act(async () => old.resolve(ok(summary("Old answer"))));
  expect(screen.queryByText("Old answer")).toBeNull();
  await act(async () => current.resolve(ok(summary("Allowed sessions"))));
  expect(screen.getByText("Allowed sessions")).toBeTruthy();
});

test.each(["refusal", "prices"])(
  "a change of %s hides the old figures before the next answer",
  async (reason) => {
    const initial = { ...sampleSettings, usageSources: { codex: true } };
    const source = createMockSource(
      { projects: [], sessions: [], settings: initial },
      {
        usageSources: [{ agent: "codex", name: "Codex", limits: true, history: true }],
      },
    );
    const outdated = answer(),
      updated = answer(),
      pending = answer();
    vi.spyOn(source, "usageReport")
      .mockResolvedValueOnce(ok(summary("Old reading")))
      .mockResolvedValueOnce(ok(summary("Old month")))
      .mockReturnValueOnce(outdated.promise)
      .mockReturnValueOnce(updated.promise)
      .mockReturnValueOnce(pending.promise);
    openUsage(source);
    await screen.findByText("Old reading");
    click("30d");
    await screen.findByText("Old month");
    click("7d");
    expect(screen.getByText("Old reading")).toBeTruthy();
    const settings =
      reason === "refusal"
        ? { ...initial, usageSources: { codex: false } }
        : {
            ...initial,
            priceOverrides: [
              { agent: null, model: "Reef", input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
            ],
          };
    act(() => source.put({ settings }));
    expect(screen.queryByText("Old reading")).toBeNull();
    expect(screen.queryByText("Old month")).toBeNull();
    await act(async () => outdated.resolve(ok(summary("Late reading"))));
    expect(screen.queryByText("Late reading")).toBeNull();
    await act(async () => updated.resolve(ok(summary("Allowed"))));
    expect(screen.getByText("Allowed")).toBeTruthy();
    click("30d");
    expect(screen.queryByText("Old month")).toBeNull();
    await act(async () => pending.resolve(ok(summary("Allowed month"))));
    expect(screen.getByText("Allowed month")).toBeTruthy();
  },
);

test("the agent and grouping select their own remembered answers and refresh them", async () => {
  const source = computer();
  const user = setupUser();
  const later = answer();
  const report = vi.spyOn(source, "usageReport").mockImplementation(async ({ agent, by }) => {
    const name = (agent ?? "All") + " " + by;
    const value = summary(name);
    if (by === "session")
      value.rows = [{ ...value.totals, agent: agent ?? "codex", session: "s", title: name }];
    return ok(value);
  });
  const choose = async (control: string, name: string) => {
    await user.click(screen.getByRole("combobox", { name: control }));
    await user.click(await screen.findByRole("option", { name }));
  };
  openUsage(source);
  await screen.findByText("All model");
  await choose("Usage agent", "Codex");
  await screen.findByText("codex model");
  await choose("Breakdown", "Session");
  await screen.findByText("codex session");
  await choose("Usage agent", "All agents");
  await screen.findByText("All session");
  report.mockReturnValue(later.promise);
  await choose("Usage agent", "Codex");
  expect(within(screen.getByRole("grid")).getByText("codex session")).toBeTruthy();
  await choose("Breakdown", "Model");
  expect(screen.getByText("codex model")).toBeTruthy();
  expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ agent: "codex", by: "model" }));
  await act(async () => later.resolve(ok(summary("New model"))));
  expect(screen.getByText("New model")).toBeTruthy();
});
