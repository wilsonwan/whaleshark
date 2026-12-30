import { act, fireEvent, screen } from "@testing-library/react";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { failed, ok, type Outcome } from "../sessions";
import { createMockSource, sampleSettings } from "../test/app";
import { deferred } from "../test/agents";
import { setupUser } from "../test/fast-clock";
import type { Report } from "./report";
import { computer, openUsage, pass, summary, together } from "./test-usage";

function connection(fields: object) {
  const network = Object.assign(new EventTarget(), fields);
  Object.defineProperty(navigator, "connection", { value: network, configurable: true });
  onTestFinished(() => {
    Reflect.deleteProperty(navigator, "connection");
  });
  return (changes: object) => {
    Object.assign(network, changes);
    network.dispatchEvent(new Event("change"));
  };
}

test("the other periods wait for every computer, then run one request at a time", async () => {
  vi.useFakeTimers();
  const bay = computer(),
    coast = computer();
  const requests: string[] = [];
  const waiting = deferred<Outcome<Report>>();
  const ahead = deferred<Outcome<Report>>();
  for (const [id, source] of [
    ["Bay", bay],
    ["Coast", coast],
  ] as const)
    vi.spyOn(source, "usageReport").mockImplementation(async ({ buckets }) => {
      const name = id + " " + buckets!.length;
      requests.push(name);
      if (name === "Coast 7") return waiting.promise;
      if (name === "Bay 24") return ahead.promise;
      return ok(summary(name));
    });
  const { source } = together({ Bay: bay, Coast: coast });
  const view = openUsage(source);
  await pass(5000);
  expect(requests).toEqual(["Bay 7", "Coast 7"]);
  await act(async () => waiting.resolve(ok(summary("Coast 7"))));
  await pass(5000);
  expect(requests).toEqual(["Bay 7", "Coast 7", "Bay 24"]);
  await act(async () => ahead.resolve(ok(summary("Bay 24"))));
  await pass(5000);
  expect(requests).toEqual([
    "Bay 7",
    "Coast 7",
    "Bay 24",
    "Coast 24",
    "Bay 30",
    "Coast 30",
    "Bay 90",
    "Coast 90",
  ]);
  expect(screen.queryByText("Bay 24")).toBeNull();
  fireEvent.click(screen.getByText("24h"));
  expect(screen.getByText("Bay 24")).toBeTruthy();
  expect(screen.getByText("Coast 24")).toBeTruthy();
  expect(requests.slice(-2)).toEqual(["Bay 24", "Coast 24"]);
  view.unmount();
  await pass(5000);
  expect(requests).toHaveLength(10);
});

test("a person's new question gets through while an idle request is outstanding", async () => {
  vi.useFakeTimers();
  const source = computer();
  const idle = deferred<Outcome<Report>>();
  const foreground = deferred<Outcome<Report>>();
  const report = vi
    .spyOn(source, "usageReport")
    .mockResolvedValueOnce(ok(summary("Week")))
    .mockReturnValueOnce(idle.promise)
    .mockReturnValueOnce(foreground.promise);
  openUsage(source);
  await pass(0);
  await pass(1000);
  expect(report.mock.calls[1]![0].buckets).toHaveLength(24);
  fireEvent.click(screen.getByText("30d"));
  await pass(0);
  expect(report.mock.calls[2]![0].buckets).toHaveLength(30);
  await act(async () => idle.resolve(ok({ ...summary("Idle"), next: 200 })));
  await pass(5000);
  expect(screen.queryByText("Idle")).toBeNull();
  expect(report).toHaveBeenCalledTimes(3);
  await act(async () => foreground.resolve(ok(summary("Month"))));
  expect(screen.getByText("Month")).toBeTruthy();
});

test("reading ahead waits through a history scan and then skips the failed computer", async () => {
  vi.useFakeTimers();
  const bay = computer(),
    coast = computer();
  const scan = vi
    .spyOn(bay, "usageReport")
    .mockResolvedValueOnce(ok({ ...summary("Reef"), scanning: true }))
    .mockResolvedValue(ok(summary("Reef")));
  const error = vi.spyOn(coast, "usageReport").mockResolvedValue(failed("Disk error"));
  const { source } = together({ Bay: bay, Coast: coast });
  openUsage(source);
  await pass(0);
  await pass(1400);
  expect(scan).toHaveBeenCalledTimes(1);
  await pass(100);
  expect(scan).toHaveBeenCalledTimes(2);
  await pass(3000);
  expect(scan.mock.calls.map(([query]) => query.buckets?.length)).toEqual([7, 7, 24, 30, 90]);
  expect(error).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("alert").textContent).toContain("Coast");
});

test("the half-second hold ends on time without starting extra reports while permission is unresolved", async () => {
  vi.useFakeTimers();
  const source = createMockSource({
    projects: [],
    sessions: [],
    settings: { ...sampleSettings, usageSources: {} },
  });
  const answer = deferred<Awaited<ReturnType<typeof source.usageSources>>>();
  vi.spyOn(source, "usageSources").mockReturnValue(answer.promise);
  const report = vi.spyOn(source, "usageReport").mockResolvedValue(ok(summary("Reef")));
  openUsage(source);
  await pass(499);
  expect(screen.queryByText("Reef")).toBeNull();
  await pass(1);
  expect(screen.getByText("Reef")).toBeTruthy();
  await pass(3000);
  expect(report).toHaveBeenCalledTimes(1);
  await act(async () =>
    answer.resolve(ok([{ agent: "codex", name: "Codex", history: true, limits: true }])),
  );
  await pass(3000);
  expect(screen.getByText("Which agents may Usage read?")).toBeTruthy();
  expect(report).toHaveBeenCalledTimes(1);
});

test("the page waits for scrolling, keys and the browser's idle time", async () => {
  vi.useFakeTimers();
  const idle: (() => void)[] = [];
  vi.stubGlobal("requestIdleCallback", (run: () => void) => idle.push(run));
  const cancel = vi.fn();
  vi.stubGlobal("cancelIdleCallback", cancel);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const source = computer();
  const report = vi.spyOn(source, "usageReport").mockResolvedValue(ok(summary("Reef")));
  const view = openUsage(source);
  await pass(0);
  const grid = screen.getByRole("grid");
  await pass(500);
  fireEvent.scroll(grid);
  await pass(500);
  expect(idle).toHaveLength(0);
  await pass(100);
  fireEvent.keyDown(grid, { key: "Home" });
  expect(cancel).toHaveBeenCalledWith(1);
  await pass(600);
  expect(idle).toHaveLength(2);
  expect(report).toHaveBeenCalledTimes(1);
  await act(async () => idle[1]!());
  expect(report).toHaveBeenCalledTimes(2);
  await pass(600);
  view.unmount();
  expect(cancel).toHaveBeenLastCalledWith(3);
  await act(async () => idle[2]!());
  expect(report).toHaveBeenCalledTimes(2);
});

test.each([
  { saveData: true },
  { metered: true },
  { type: "cellular" },
  { effectiveType: "slow-2g" },
  { effectiveType: "2g" },
  { effectiveType: "3g" },
  { downlink: 0.5 },
  { rtt: 800 },
])("there are no idle reports on a restricted connection %o", async (network) => {
  vi.useFakeTimers();
  connection(network);
  const source = computer();
  const report = vi.spyOn(source, "usageReport").mockResolvedValue(ok(summary("Reef")));
  openUsage(source);
  await pass(0);
  await pass(5000);
  expect(report).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Reef")).toBeTruthy();
});

test("a network change stops the next page and no more work starts after leaving", async () => {
  vi.useFakeTimers();
  const change = connection({ effectiveType: "4g" });
  const source = computer();
  const page = deferred<Outcome<Report>>();
  const report = vi
    .spyOn(source, "usageReport")
    .mockResolvedValue(ok(summary("Week")))
    .mockResolvedValueOnce(ok(summary("Week")))
    .mockReturnValueOnce(page.promise);
  const view = openUsage(source);
  await pass(0);
  await pass(1000);
  expect(report).toHaveBeenCalledTimes(2);
  change({ saveData: true });
  await act(async () => page.resolve(ok({ ...summary("Day"), next: 200 })));
  await pass(5000);
  expect(report).toHaveBeenCalledTimes(2);
  change({ saveData: false });
  await pass(1000);
  expect(report).toHaveBeenCalledTimes(3);
  expect(report.mock.calls[2]![0].buckets).toHaveLength(24);
  view.unmount();
  await pass(5000);
  expect(report).toHaveBeenCalledTimes(3);
});

test("reading ahead keeps the chosen agent and grouping, including later pages", async () => {
  const source = computer();
  const user = setupUser();
  const report = vi
    .spyOn(source, "usageReport")
    .mockImplementation(async ({ by, buckets, offset }) => {
      const result = summary("Reef");
      if (by === "session") {
        const title = buckets!.length + " / " + (offset ?? 0);
        result.rows = [{ ...result.totals, agent: "codex", session: title, title }];
        if (!offset) result.next = 200;
      }
      return ok(result);
    });
  openUsage(source);
  await screen.findByText("Reef");
  await user.click(screen.getByRole("combobox", { name: "Usage agent" }));
  await user.click(await screen.findByRole("option", { name: "Codex" }));
  await user.click(screen.getByRole("combobox", { name: "Breakdown" }));
  await user.click(await screen.findByRole("option", { name: "Session" }));
  await screen.findByText("7 / 200");
  vi.useFakeTimers();
  report.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Refresh usage" }));
  await pass(0);
  await pass(5000);
  expect(report.mock.calls.map(([p]) => [p.buckets?.length, p.offset ?? 0])).toEqual([
    [7, 0],
    [7, 200],
    [24, 0],
    [24, 200],
    [30, 0],
    [30, 200],
    [90, 0],
    [90, 200],
  ]);
  for (const [query] of report.mock.calls)
    expect(query).toMatchObject({ agent: "codex", by: "session", scope: "all" });
  fireEvent.click(screen.getByText("90d"));
  expect(screen.getByText("90 / 200")).toBeTruthy();
  await pass(0);
});
