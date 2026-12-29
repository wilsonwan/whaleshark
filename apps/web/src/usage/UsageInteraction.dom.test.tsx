import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Profiler } from "react";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { failed, ok, SourceProvider, type Outcome } from "../sessions";
import { deferred } from "../test/agents";
import { setupUser, useFastClock } from "../test/fast-clock";
import { day, session, T0 } from "../test/sessions";
import * as breakdown from "./breakdown";
import * as dashboard from "./dashboard";
import * as figures from "./report";
import type { Report } from "./report";
import { computer, emptyReport, openUsage, pass, summary, together } from "./test-usage";
import { UsageWorkspace } from "./UsageWorkspace";

function many(): Report {
  const report = summary("Model");
  report.rows = Array.from({ length: 2000 }, (_, index) => ({
    ...report.totals,
    agent: "codex",
    model: "Reef " + index,
  }));
  return report;
}

function active(grid: HTMLElement) {
  return document.getElementById(grid.getAttribute("aria-activedescendant")!)!;
}

function page(data: Report, offset = 0): Report {
  const end = offset + 200;
  return { ...data, rows: data.rows.slice(offset, end), next: end < data.rows.length ? end : null };
}

test("the keyboard and search reach rows outside the view with their names, positions and values", async () => {
  const source = computer();
  vi.spyOn(source, "usageReport").mockResolvedValue(ok(many()));
  openUsage(source);
  const grid = await screen.findByRole("grid", { name: "Usage breakdown" });
  const key = (key: string) => fireEvent.keyDown(grid, { key });
  grid.focus();
  expect(screen.queryByText("Reef 1999")).toBeNull();
  expect(grid.getAttribute("aria-rowcount")).toBe("2000");
  key("End");
  expect(grid.scrollTop).toBeGreaterThan(90000);
  expect(within(grid).getAllByRole("row").length).toBeLessThan(25);
  expect(active(grid).parentElement?.getAttribute("aria-rowindex")).toBe("2000");
  expect(active(grid)).toBe(within(grid).getByRole("gridcell", { name: "Codex Reef 1999 $1.00" }));
  key("ArrowUp");
  expect(active(grid).textContent).toContain("Reef 1998");
  key("PageUp");
  expect(active(grid).textContent).toContain("Reef 1991");
  key("Home");
  expect(grid.scrollTop).toBe(0);
  key("ArrowDown");
  key("PageDown");
  expect(active(grid).textContent).toContain("Reef 8");
  expect(document.activeElement).toBe(grid);
  const search = screen.getByRole("searchbox", { name: "Search breakdown" });
  act(() => search.focus());
  fireEvent.change(search, { target: { value: "reef 1789" } });
  expect(grid.getAttribute("aria-rowcount")).toBe("1");
  expect(active(grid).textContent).toContain("Reef 1789");
  expect(screen.getByText("1 of 2000")).toBeTruthy();
  fireEvent.change(search, { target: { value: "missing" } });
  expect(screen.getByText("No matches")).toBeTruthy();
  expect(grid.hasAttribute("aria-activedescendant")).toBe(false);
  fireEvent.change(search, { target: { value: "" } });
  expect(grid.getAttribute("aria-rowcount")).toBe("2000");
  expect(document.activeElement).toBe(search);
});

test("ten pages keep the keyboard row in view when its rank changes and keep a focused search as rows shrink", async () => {
  const source = computer();
  let data = many();
  const read = vi
    .spyOn(source, "usageReport")
    .mockImplementation(async ({ offset }) => ok(page(data, offset)));
  openUsage(source);
  const grid = await screen.findByRole("grid");
  await waitFor(() => expect(grid.getAttribute("aria-rowcount")).toBe("2000"));
  expect(read).toHaveBeenCalledTimes(10);
  grid.focus();
  fireEvent.keyDown(grid, { key: "End" });
  expect(active(grid).textContent).toContain("Reef 1999");
  data = many();
  data.rows[1999]!.reportedCostMicros = 3_000_000;
  const refresh = screen.getByRole("button", { name: "Refresh usage" });
  await act(async () => {
    fireEvent.click(refresh);
  });
  expect(read).toHaveBeenCalledTimes(20);
  expect(active(grid).textContent).toContain("Reef 1999");
  expect(active(grid).parentElement?.getAttribute("aria-rowindex")).toBe("1");
  expect(grid.scrollTop).toBe(0);
  expect(document.activeElement).toBe(grid);
  const search = screen.getByRole("searchbox");
  act(() => search.focus());
  data = summary("Only one");
  await act(async () => {
    fireEvent.click(refresh);
  });
  expect(grid.getAttribute("aria-rowcount")).toBe("1");
  expect(screen.getByText("Only one")).toBeTruthy();
  expect(document.activeElement).toBe(search);
});

test("a background refresh keeps the page, the visible row and keyboard focus in place", async () => {
  const source = computer();
  const next = deferred<Outcome<Report>>();
  vi.spyOn(source, "usageReport")
    .mockResolvedValueOnce(ok(many()))
    .mockReturnValueOnce(next.promise);
  const first = openUsage(source);
  await screen.findByText("Reef 0");
  first.unmount();
  const view = openUsage(source);
  const page = view.container.firstElementChild!;
  page.scrollTop = 120;
  const grid = screen.getByRole("grid");
  grid.focus();
  grid.scrollTop = 48 * 500 + 11;
  fireEvent.scroll(grid);
  fireEvent.keyDown(grid, { key: "ArrowDown" });
  const row = screen.getByTitle("Reef 501");
  expect(active(grid).contains(row)).toBe(true);
  expect(screen.queryByText("Reef 0")).toBeNull();
  const updated = many();
  updated.rows.unshift({
    ...updated.totals,
    model: "Leading",
    agent: "codex",
    reportedCostMicros: 2_000_000,
  });
  await act(async () => next.resolve(ok(updated)));
  expect(screen.getByTitle("Reef 501")).toBe(row);
  expect(active(grid).contains(row)).toBe(true);
  expect(grid.scrollTop).toBe(48 * 501 + 11);
  expect(page.scrollTop).toBe(120);
  expect(document.activeElement).toBe(grid);
  expect(grid.getAttribute("aria-rowcount")).toBe("2001");
});

test("a long list cannot hide a shorter remembered period while it refreshes", async () => {
  vi.useFakeTimers();
  const source = computer();
  const late = deferred<Outcome<Report>>();
  vi.spyOn(source, "usageReport")
    .mockResolvedValueOnce(ok(summary("This week")))
    .mockResolvedValueOnce(ok(many()))
    .mockReturnValueOnce(late.promise);
  openUsage(source);
  await pass(0);
  fireEvent.click(screen.getByText("30d"));
  await pass(0);
  const grid = screen.getByRole("grid");
  grid.scrollTop = 1499 * 48;
  fireEvent.scroll(grid);
  expect(screen.getByTitle("Reef 1499")).toBeTruthy();
  fireEvent.click(screen.getByText("7d"));
  expect(screen.getByText("This week")).toBeTruthy();
  await act(async () => late.resolve(ok(summary("New week"))));
  expect(screen.getByText("New week")).toBeTruthy();
});

test("a scan with only one page keeps the row being read until the new breakdown is ready", async () => {
  vi.useFakeTimers();
  const source = computer();
  const data = many();
  const read = vi
    .spyOn(source, "usageReport")
    .mockImplementation(async ({ offset }) => ok(page(data, offset)));
  const first = openUsage(source);
  await pass(0);
  first.unmount();
  read.mockResolvedValueOnce(ok({ ...page(data), scanning: true }));
  openUsage(source);
  const grid = screen.getByRole("grid");
  grid.focus();
  const top = 1499 * 48;
  grid.scrollTop = top;
  fireEvent.scroll(grid);
  const row = screen.getByTitle("Reef 1499");
  await pass(0);
  expect(screen.getByText(/Reading history/)).toBeTruthy();
  expect(grid.getAttribute("aria-rowcount")).toBe("2000");
  expect(active(grid).contains(row)).toBe(true);
  data.sessions = 2;
  await pass(1500);
  expect(screen.getByText("2 sessions")).toBeTruthy();
  expect(screen.queryByText(/Reading history/)).toBeNull();
  expect(active(grid).contains(row)).toBe(true);
  expect(grid.scrollTop).toBe(top);
  expect(document.activeElement).toBe(grid);
});

test("empty replies keep the focused grid and search while the only busy computer scans history", async () => {
  vi.useFakeTimers({ now: T0 });
  const bay = computer(),
    coast = computer();
  const { source } = together({ Bay: bay, Coast: coast });
  const data = many();
  const values = Array<[number, number]>(7).fill([0, 0]);
  values[0] = [50, 1_000_000];
  data.trend = [{ agent: "codex", values }];
  vi.spyOn(bay, "usageReport").mockResolvedValue(ok(emptyReport()));
  const read = vi
    .spyOn(coast, "usageReport")
    .mockImplementation(async ({ offset }) => ok(page(data, offset)));
  const first = openUsage(source);
  await pass(0);
  first.unmount();
  vi.setSystemTime(T0 + day);
  const late = deferred<Outcome<Report>>();
  read.mockReturnValueOnce(late.promise);
  openUsage(source);
  const search = screen.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "Reef" } });
  const grid = screen.getByRole("grid");
  grid.focus();
  grid.scrollTop = 1499 * 48 + 11;
  fireEvent.scroll(grid);
  fireEvent.keyDown(grid, { key: "ArrowDown" });
  expect(active(grid).textContent).toContain("Reef 1500");
  function expectWaitingGrid() {
    expect(grid.isConnected).toBe(true);
    expect(document.activeElement).toBe(grid);
    expect(grid.scrollTop).toBe(1499 * 48 + 11);
    expect(grid.getAttribute("aria-rowcount")).toBe("-1");
    expect(screen.getByRole("searchbox")).toBe(search);
    expect(search).toHaveProperty("value", "Reef");
    expect(screen.getByText("0 sessions")).toBeTruthy();
    expect(screen.queryByText("$1.00")).toBeNull();
    expect(screen.queryByText("Reef 1500")).toBeNull();
    expect(screen.queryByText("No matches")).toBeNull();
    expect(screen.queryByText("No usage in this period")).toBeNull();
  }
  await pass(0);
  expectWaitingGrid();
  expect(screen.getByText(/Reading usage on Coast/)).toBeTruthy();
  const scanning = ok({ ...emptyReport(), scanning: true });
  read.mockResolvedValueOnce(scanning);
  await act(async () => late.resolve(scanning));
  expectWaitingGrid();
  expect(screen.getByText(/Reading history on Coast/)).toBeTruthy();
  await pass(1500);
  expectWaitingGrid();
  data.rows = data.rows.slice(1);
  await pass(1500);
  expect(screen.queryByText(/Reading history/)).toBeNull();
  expect(search).toHaveProperty("value", "Reef");
  expect(grid.scrollTop).toBe(1498 * 48 + 11);
  expect(active(grid).textContent).toContain("Reef 1500");
  expect(document.activeElement).toBe(grid);
});

test("refreshing during an empty scan keeps the grid until the result is final", async () => {
  vi.useFakeTimers({ now: T0 });
  const source = computer();
  const scanning = ok({ ...emptyReport(), scanning: true });
  vi.spyOn(source, "usageReport")
    .mockResolvedValueOnce(ok(summary("Expired")))
    .mockResolvedValueOnce(scanning)
    .mockResolvedValueOnce(scanning)
    .mockResolvedValueOnce(ok(emptyReport()));
  openUsage(source);
  await pass(0);
  const grid = screen.getByRole("grid");
  const refresh = screen.getByRole("button", { name: "Refresh usage" });
  vi.setSystemTime(T0 + day);
  fireEvent.click(refresh);
  await pass(0);
  expect(grid.isConnected).toBe(true);
  expect(screen.queryByText("Expired")).toBeNull();
  fireEvent.click(refresh);
  expect(grid.isConnected).toBe(true);
  await pass(0);
  expect(grid.isConnected).toBe(true);
  await pass(1500);
  expect(screen.queryByRole("grid")).toBeNull();
  expect(screen.getByText("No usage in this period")).toBeTruthy();
});

async function refreshSessions() {
  vi.setSystemTime(T0);
  const user = setupUser();
  const source = computer();
  const sessionFigures = summary("Reef").totals;
  const rows = Array.from({ length: 2000 }, (_, i) => ({
    ...sessionFigures,
    agent: "codex",
    session: String(i),
    title: "Dive " + i,
  }));
  const values = Array<[number, number]>(7).fill([0, 0]);
  values[0] = [50, 1_000_000];
  values[6] = [99_950, 1_999_000_000];
  const data: Report = {
    ...summary("Reef", 2000),
    sessions: rows.length,
    rows,
    trend: [{ agent: "codex", values }],
  };
  const read = vi
    .spyOn(source, "usageReport")
    .mockImplementation(async ({ by, offset }) =>
      ok(by === "session" ? page(data, offset) : summary("Model")),
    );
  async function sessions() {
    await user.click(screen.getByRole("combobox", { name: "Breakdown" }));
    await user.click(await screen.findByRole("option", { name: "Session" }));
  }
  const first = openUsage(source);
  await pass(0);
  await sessions();
  expect(screen.getByRole("grid").getAttribute("aria-rowcount")).toBe("2000");
  first.unmount();
  vi.setSystemTime(T0 + day);
  openUsage(source);
  await pass(0);
  const initial = deferred<Outcome<Report>>();
  const next = deferred<Outcome<Report>>();
  read.mockReturnValueOnce(initial.promise).mockReturnValueOnce(next.promise);
  await sessions();
  const grid = screen.getByRole("grid");
  grid.focus();
  grid.scrollTop = 1499 * 48 + 11;
  fireEvent.scroll(grid);
  fireEvent.keyDown(grid, { key: "ArrowDown" });
  expect(active(grid).textContent).toContain("Dive 1500");
  const group = within(grid).getByRole("rowgroup");
  const padding = group.style.paddingTop;
  data.rows = data.rows.slice(1);
  data.sessions = 1999;
  data.totals = summary("Reef", 1999).totals;
  data.trend = [{ agent: "codex", values: [...values.slice(1), [0, 0]] }];
  await act(async () => initial.resolve(ok(page(data))));
  expect(screen.getByText("Reported cost").nextElementSibling?.textContent).toBe("$1,999.00");
  expect(screen.queryByText(/previous breakdown/)).toBeNull();
  expect(screen.queryByText("Dive 1500")).toBeNull();
  expect(grid.getAttribute("aria-rowcount")).toBe("-1");
  expect(grid.hasAttribute("aria-activedescendant")).toBe(false);
  expect(group.style.paddingTop).toBe(padding);
  expect(grid.scrollTop).toBe(1499 * 48 + 11);
  expect(document.activeElement).toBe(grid);
  return { grid, next, data, read };
}

test("a session keeps its place across incomplete pages after the oldest day's spending expires", async () => {
  useFastClock();
  const { grid, next, data } = await refreshSessions();
  fireEvent.scroll(grid);
  await act(async () => next.resolve(ok(page(data, 200))));
  expect(grid.getAttribute("aria-rowcount")).toBe("1999");
  expect(grid.scrollTop).toBe(1498 * 48 + 11);
  expect(active(grid).textContent).toContain("Dive 1500");
  expect(active(grid).parentElement?.getAttribute("aria-rowindex")).toBe("1500");
  expect(document.activeElement).toBe(grid);
});

test("choosing a new session while the next page loads replaces the saved place", async () => {
  useFastClock();
  const { grid, next, data } = await refreshSessions();
  fireEvent.keyDown(grid, { key: "Home" });
  fireEvent.keyDown(grid, { key: "ArrowDown" });
  expect(active(grid).textContent).toContain("Dive 2");
  await act(async () => next.resolve(ok(page(data, 200))));
  expect(grid.scrollTop).toBe(0);
  expect(active(grid).textContent).toContain("Dive 2");
  expect(document.activeElement).toBe(grid);
});

test("clicking a new row takes precedence when the old session returns on the last page", async () => {
  useFastClock();
  const { grid, next, data, read } = await refreshSessions();
  const last = deferred<Outcome<Report>>();
  [data.rows[1499], data.rows[1998]] = [data.rows[1998]!, data.rows[1499]!];
  read.mockImplementation(async ({ offset }) =>
    offset === 1600 ? last.promise : ok(page(data, offset)),
  );
  await act(async () => next.resolve(ok(page(data, 200))));
  const chosen = screen.getByTitle("Dive 1501");
  fireEvent.click(chosen);
  expect(active(grid).contains(chosen)).toBe(true);
  await act(async () => last.resolve(ok(page(data, 1600))));
  expect(active(grid).contains(chosen)).toBe(true);
  expect(grid.scrollTop).toBe(1499 * 48 + 11);
});

test("a failed page leaves the available rows reachable without waiting for a missing session", async () => {
  useFastClock();
  const { grid, next } = await refreshSessions();
  await act(async () => next.resolve(failed("Read stopped")));
  expect(screen.getByRole("alert").textContent).toContain("Read stopped");
  expect(grid.getAttribute("aria-rowcount")).toBe("200");
  expect(active(grid)).toBeTruthy();
  fireEvent.keyDown(grid, { key: "End" });
  expect(active(grid).textContent).toContain("Dive 200");
  expect(document.activeElement).toBe(grid);
});

test("a graph hover, a metric change and an unrelated edit leave unchanged work alone", async () => {
  const source = computer();
  const data = summary("Reef");
  data.trend = [{ agent: "codex", values: Array.from({ length: 7 }, (_, i) => [i, i * 10000]) }];
  const report = vi.spyOn(source, "usageReport").mockResolvedValue(ok(data));
  const rank = vi.spyOn(breakdown, "ranked");
  const trends = vi.spyOn(dashboard, "trends");
  const combine = vi.spyOn(figures, "combine");
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  const draw = vi.fn();
  render(
    <SourceProvider source={source}>
      <Profiler id="usage" onRender={draw}>
        <UsageWorkspace />
      </Profiler>
    </SourceProvider>,
  );
  const chart = await screen.findByRole("slider", { name: "Cost by agent" });
  const plot = screen.getByRole("img", { name: "Cost by agent" });
  const line = plot.querySelectorAll("path")[1]!;
  expect(line.getAttribute("d")).toContain("L900.0");
  const update = vi.spyOn(line, "setAttribute");
  const totals = screen.getByRole("article", { name: "Totals" });
  const mix = screen.getByText("Token mix");
  vi.spyOn(chart, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 200));
  vi.clearAllMocks();
  act(() => source.put({ sessions: [session("another", { agent: "codex", title: "Typing" })] }));
  expect(draw).not.toHaveBeenCalled();
  fireEvent.pointerMove(chart, { clientX: 200 });
  expect(chart.getAttribute("aria-valuenow")).toBe("2");
  expect(update).not.toHaveBeenCalled();
  expect(trends).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Tokens"));
  expect(screen.getByRole("slider", { name: "Tokens by agent" })).toBe(chart);
  expect(screen.getByRole("article", { name: "Totals" })).toBe(totals);
  expect(screen.getByText("Token mix")).toBe(mix);
  expect(trends).toHaveBeenCalledTimes(1);
  expect(rank).not.toHaveBeenCalled();
  expect(combine).not.toHaveBeenCalled();
  expect(report).not.toHaveBeenCalled();
});
