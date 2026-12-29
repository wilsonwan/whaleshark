import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Profiler } from "react";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { ok, SourceProvider, type Outcome } from "../sessions";
import { deferred } from "../test/agents";
import { session } from "../test/sessions";
import * as breakdown from "./breakdown";
import * as dashboard from "./dashboard";
import * as figures from "./report";
import type { Report } from "./report";
import { computer, openUsage, pass, summary } from "./test-usage";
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
