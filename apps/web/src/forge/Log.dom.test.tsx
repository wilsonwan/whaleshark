import { act, fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, afterEach, expect, test, vi } from "vite-plus/test";
import { showView } from "../history/history";
import { createMockSource } from "../sessions/mock";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { deferred } from "../test/agents";
import { renderApp } from "../test/app";
import { session, project } from "../test/sessions";
import { createMockForgeSource } from "./mock-source";
import { forgeActions } from "./navigation";
import type { Reply } from "./source";
import { extendLog } from "./log-range";
import { showEverythingInForge, actionButton } from "../test/forge";

beforeEach(showEverythingInForge);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
function setup() {
  const source = createMockSource({ projects: [project("p1")], sessions: [session("s")] });
  const forge = createMockForgeSource("p1", "s");
  source.forge = () => forge;
  renderApp({ source });
  return {
    forge,
    run: vi.spyOn(forge, "run"),
    log: vi.spyOn(forge, "log"),
    search: vi.spyOn(forge, "logSearch"),
  };
}
const open = async () =>
  act(async () => {
    showView({ kind: "forge", project: "p1", machine: "local", tab: "runs", item: "1001" });
  });
const region = () => screen.getByRole("region", { name: "Forge" });
const content = () => region().textContent!;
const click = async (name: string) =>
  act(async () => {
    fireEvent.click(actionButton(region(), name));
  });
const input = () => within(region()).getByLabelText("Search the log");
const change = (value: string) => fireEvent.change(input(), { target: { value } });
const enter = async (shiftKey = false) =>
  act(async () => {
    fireEvent.keyDown(document.activeElement!, { key: "Enter", shiftKey });
  });
const page = (first: number, count: number, total = 50000) => ({
  lines: Array.from({ length: count }, (_, i) => ({
    line: first + i,
    text: "L" + (first + i),
    time: 1,
    cut: false,
  })),
  dropped: 77,
  total,
  complete: false,
  more: first + count <= total,
});
test("unfinished runs, jobs in source order, exact omissions, hidden fields, no polling or speculative logs", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  const { forge, run, log, search } = setup();
  const sample = await createMockForgeSource("p1").run({ run: "1001" });
  if (!sample.ok) throw Error();
  const r = sample.value.run;
  const mark = "\u202e";
  Object.assign(r, {
    workflow: "workflow" + mark,
    title: "title" + mark,
    branch: "branch" + mark,
    headCommit: "head" + mark,
    event: "event" + mark,
    actor: { login: "who" + mark },
    status: "running",
    result: null,
    jobsMore: 4,
  });
  const j = r.jobs[0]!;
  j.url = "javascript:bad";
  r.jobs.push({
    ...j,
    id: "2",
    name: "Failed" + mark,
    result: "failed",
    stepsMore: 3,
    steps: [{ ...j.steps[0]!, name: "Step" + mark }],
    url: "https://example.com/job",
  });
  run.mockResolvedValue(sample);
  await open();
  expect(region().querySelectorAll("[data-hidden-character]")).toHaveLength(8);
  expect(content()).toContain("4 more jobs omitted");
  expect(content()).toContain("3 more steps omitted");
  expect(within(region()).getByLabelText("running")).toBeTruthy();
  expect(content().indexOf("Build")).toBeLessThan(content().indexOf("Failed"));
  for (const job of region().querySelectorAll<HTMLElement>("li[data-job]")) {
    const failed = !!job.querySelector(':scope > div [aria-label="failed"]');
    expect(!!job.querySelector("[data-steps]")).toBe(failed);
    const show = within(job).queryByRole("button", { name: "Show steps" });
    if (show) fireEvent.click(show);
  }
  expect(
    within(region()).getByRole("link", { name: "Open job on GitHub" }).getAttribute("href"),
  ).toBe("https://example.com/job");
  await act(() => vi.advanceTimersByTimeAsync(3600000));
  expect(run).toHaveBeenCalledTimes(1);
  expect(log).not.toHaveBeenCalled();
  const pending = deferred<Outcome<Reply<"log">>>();
  log.mockReturnValueOnce(pending.promise);
  await click("Open log of Failed[U+202E]");
  expect(screen.getByRole("region", { name: "Log of Failed[U+202E]" })).toBeTruthy();
  expect(
    screen
      .getByRole("region", { name: "Log of Failed[U+202E]" })
      .querySelector("h3 [data-hidden-character]"),
  ).toBeTruthy();
  await click("Open log of Build");
  await act(async () => pending.resolve(failed("late job")));
  expect(content()).not.toContain("late job");
  expect(content()).toContain("Lines 49801–50000");
  await act(() => vi.advanceTimersByTimeAsync(3600000));
  expect(log).toHaveBeenCalledTimes(2);
  expect(search).not.toHaveBeenCalled();
  const next = await createMockForgeSource("p1").run({ run: "1001" });
  if (!next.ok) throw Error();
  next.value.run.attempt = 2;
  run.mockResolvedValue(next);
  await click("Refresh");
  expect(forge.log).toHaveBeenLastCalledWith({ job: "51", from: -200, count: 200, refresh: true });
  expect(content()).toContain("Attempt 2");
});
test("short tail, lost and cut lines, a contiguous earlier range, later pages and plain text copy", async () => {
  const { log } = setup();
  const tail = page(1003, 2);
  tail.lines[1]!.text = "end\u202e";
  tail.lines[1]!.cut = true;
  log
    .mockResolvedValueOnce(ok(tail))
    .mockResolvedValueOnce(ok(page(3, 200)))
    .mockResolvedValueOnce(ok(page(203, 800)))
    .mockResolvedValueOnce(ok(page(1005, 2)))
    .mockResolvedValueOnce(ok(page(1007, 1)));
  await open();
  await click("Open log of Build");
  expect(log).toHaveBeenCalledExactlyOnceWith({ job: "51", from: -200, count: 200 });
  expect(content()).toContain("77 earlier lines were lost");
  expect(content()).toContain("[cut]");
  expect(region().querySelector('[data-log-line="1004"] [data-hidden-character]')).toBeTruthy();
  const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await click("Copy lines");
  expect(copy).toHaveBeenCalledWith("L1003\nend\u202e");
  await click("Load earlier");
  await click("Load later");
  await click("Load later");
  expect(log.mock.calls.map(([v]) => [v.from, v.count])).toEqual([
    [-200, 200],
    [3, 1000],
    [203, 800],
    [1005, 1000],
    [1007, 1000],
  ]);
  expect(content()).toContain("Lines 3–1007");
  await click("Copy lines");
  expect(copy.mock.lastCall![0].split("\n")).toHaveLength(1005);
  expect(region().querySelectorAll("[data-log-line]").length).toBeLessThan(60);
});
test("10,000 held lines evict the far end in both directions", async () => {
  const { log } = setup();
  await open();
  await click("Open log of Build");
  for (let i = 0; i < 10; i++) await click("Load earlier");
  expect(content()).toContain("Lines 39801–49800");
  await click("Load later");
  expect(log).toHaveBeenLastCalledWith({ job: "51", from: 49801, count: 200 });
  expect(content()).toContain("Lines 40001–50000");
  const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await click("Copy lines");
  expect(copy.mock.lastCall![0].split("\n")).toEqual(
    Array.from({ length: 10000 }, (_, i) => "Build step " + (40001 + i)),
  );
});
test("search commands, 200 literal code points, match focus, backwards and forwards, and fresh tail", async () => {
  const { log, search } = setup();
  await open();
  await click("Open log of Build");
  const target = region().querySelector<HTMLElement>("[data-log-line]")!;
  expect(fireEvent.keyDown(region(), { key: "f", ctrlKey: true })).toBe(true);
  target.focus();
  fireEvent.keyDown(target, { key: "f", ctrlKey: true, repeat: true });
  expect(document.activeElement).toBe(target);
  fireEvent.keyDown(target, { key: "f", ctrlKey: true });
  expect(document.activeElement).toBe(input());
  expect(forgeActions()?.search?.()).toBe(input());
  await enter();
  const query = "😀".repeat(200);
  change(query + "x");
  await enter();
  expect(search).not.toHaveBeenCalled();
  search.mockResolvedValueOnce(ok({ matches: [10, 12, 3000], more: true }));
  change(query);
  await enter();
  expect(search).toHaveBeenCalledExactlyOnceWith({ job: "51", text: query });
  expect(content()).toContain("3 matches · More matches: narrow the search");
  expect(log).toHaveBeenLastCalledWith({ job: "51", from: 10, count: 200 });
  const focused = () => document.activeElement?.getAttribute("data-log-line");
  expect(focused()).toBe("10");
  await enter();
  expect(focused()).toBe("12");
  await enter(true);
  expect(focused()).toBe("10");
  expect(log).toHaveBeenCalledTimes(2);
  await enter(true);
  expect(focused()).toBe("3000");
  expect(log).toHaveBeenLastCalledWith({ job: "51", from: 3000, count: 200 });
  await click("Refresh log");
  expect(log).toHaveBeenLastCalledWith({ job: "51", from: -200, count: 200, refresh: true });
  expect(content()).not.toContain("More matches");
  expect(content()).toContain("Lines 49801–50000");
});
test("empty, unavailable and failed logs are distinct, and a rate limit retains the last window without retry", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  const { log } = setup();
  log
    .mockResolvedValueOnce(failed("No log yet", "not_found"))
    .mockResolvedValueOnce(failed("Download failed", "forge_failed"))
    .mockResolvedValueOnce(ok({ ...page(1, 0, 0), dropped: 0, complete: true }))
    .mockResolvedValueOnce(ok(page(1, 2)))
    .mockResolvedValueOnce(failed("Wait", "forge_rate_limited"));
  await open();
  await click("Open log of Build");
  expect(content()).toContain("No log yet");
  expect(content()).not.toContain("empty");
  await click("Refresh log");
  expect(content()).toContain("Download failed");
  await click("Refresh log");
  expect(content()).toContain("The log is empty.");
  await click("Refresh log");
  await click("Refresh log");
  expect(content()).toContain("Lines 1–2");
  expect(content()).toContain("Wait");
  await act(() => vi.advanceTimersByTimeAsync(3600000));
  expect(log).toHaveBeenCalledTimes(5);
});
test("a literal search reaches 200 matches, virtual scrolling draws distant lines, and no result never jumps", async () => {
  const { log, search } = setup();
  await open();
  await click("Open log of Build");
  const viewport = region().querySelector("[data-log-line]")!.parentElement!.parentElement!;
  fireEvent.scroll(viewport, { target: { scrollTop: 0 } });
  expect(region().querySelector('[data-log-line="49801"]')).toBeTruthy();
  input().focus();
  change("x");
  await enter();
  expect(content()).toContain("0 matches");
  expect(log).toHaveBeenCalledTimes(1);
  change("step");
  await enter(true);
  expect(search).toHaveBeenCalledTimes(2);
  expect(content()).toContain("200 matches");
  expect(log).toHaveBeenLastCalledWith({ job: "51", from: 200, count: 200 });
  expect(document.activeElement?.getAttribute("data-log-line")).toBe("200");
});

test("search respects literal spaces, NUL, repeated and composing Enter, with no automatic retry", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const { search } = setup();
  await open();
  await click("Open log of Build");
  input().focus();
  change("a\0b");
  await enter();
  expect(search).not.toHaveBeenCalled();
  change("  ");
  await act(async () => {
    fireEvent.keyDown(input(), { key: "Enter", repeat: true });
    fireEvent.keyDown(input(), { key: "Enter", isComposing: true });
  });
  expect(search).not.toHaveBeenCalled();
  search.mockResolvedValueOnce(failed("Limited", "forge_rate_limited"));
  await enter();
  await act(() => vi.advanceTimersByTimeAsync(3600000));
  expect(search).toHaveBeenCalledExactlyOnceWith({ job: "51", text: "  " });
  expect(content()).toContain("Limited");
});
test("filling earlier lines stops on an empty, gapped, overlapping, dropped, failed, overrunning or retired page", async () => {
  for (const reason of ["empty", "gap", "overlap", "dropped", "failure", "overrun", "retired"]) {
    const f = createMockForgeSource("p1");
    const reply = page(
      reason === "gap" ? 4 : reason === "overlap" ? 2 : 3,
      reason === "empty" ? 0 : reason === "overrun" ? 4 : 1,
    );
    if (reason === "dropped") reply.dropped++;
    const log = vi
      .spyOn(f, "log")
      .mockResolvedValueOnce(ok(page(1, 2)))
      .mockResolvedValueOnce(reason === "failure" ? failed("failed") : ok(reply));
    const result = await extendLog(f, "51", page(6, 10), true, () => reason !== "retired", vi.fn());
    expect(result.ok, reason).toBe(false);
    expect(log, reason).toHaveBeenCalledTimes(reason === "retired" ? 1 : 2);
    expect(log, reason).toHaveBeenNthCalledWith(1, { job: "51", from: 1, count: 5 });
  }
});
