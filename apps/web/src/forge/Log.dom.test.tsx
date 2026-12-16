import { Log } from "./Log";
import { ForgeContext } from "./reads";
import { openPalette, closePalette } from "../shell/overlays";
import { render, act, fireEvent, screen, within } from "@testing-library/react";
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
test.each(["empty", "gap", "overlap", "dropped", "failure", "overrun", "retired"])(
  "earlier fill stops on %s",
  async (reason) => {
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
    expect(result.ok).toBe(false);
    expect(log).toHaveBeenCalledTimes(reason === "retired" ? 1 : 2);
    expect(log).toHaveBeenNthCalledWith(1, { job: "51", from: 1, count: 5 });
  },
);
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
test("obsolete searches and jumps cannot replace the window or take focus away from the sidebar", async () => {
  const { search, log } = setup();
  await open();
  await click("Open log of Build");
  const held = deferred<Outcome<Reply<"logSearch">>>();
  search.mockReturnValueOnce(held.promise).mockResolvedValue(ok({ matches: [10], more: false }));
  input().focus();
  change("query");
  await act(async () => {
    fireEvent.keyDown(input(), { key: "Enter" });
    fireEvent.keyDown(input(), { key: "Enter" });
  });
  expect(search).toHaveBeenCalledTimes(1);
  change("other");
  change("query");
  await act(async () => held.resolve(ok({ matches: [11], more: false })));
  expect(log).toHaveBeenCalledTimes(1);
  const stale = deferred<Outcome<Reply<"log">>>();
  log.mockReturnValueOnce(stale.promise);
  await enter();
  change("fresh");
  await act(async () => stale.resolve(ok(page(10, 20))));
  expect(content()).toContain("Lines 49801–50000");
  const reply = deferred<Outcome<Reply<"log">>>();
  log.mockReturnValueOnce(reply.promise);
  await enter();
  const outside = screen.getByRole("button", { name: "Forge" });
  outside.focus();
  await act(async () => reply.resolve(ok(page(10, 20))));
  expect(content()).toContain("Lines 10–29");
  expect(document.activeElement).toBe(outside);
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

test("pending earlier lines share the 10,000 line budget and failure leaves a contiguous range", async () => {
  const { log } = setup();
  await open();
  await click("Open log of Build");
  for (let i = 0; i < 10; i++) await click("Load earlier");
  const held = deferred<Outcome<Reply<"log">>>();
  log
    .mockResolvedValueOnce(ok({ ...page(38801, 500), dropped: 0 }))
    .mockReturnValueOnce(held.promise);
  await click("Load earlier");
  expect(log).toHaveBeenLastCalledWith({ job: "51", from: 39301, count: 500 });
  expect(content()).toContain("Lines 39801–49300");
  await act(async () => held.resolve(failed("Interrupted")));
  expect(content()).toContain("Interrupted");
  const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await click("Copy lines");
  expect(copy.mock.lastCall![0].split("\n")).toEqual(
    Array.from({ length: 9500 }, (_, i) => "Build step " + (39801 + i)),
  );
});
test.each(["palette", "dialog"] as const)("no log shortcuts behind a %s", async (kind) => {
  const { search, run } = setup();
  await open();
  await click("Open log of Build");
  change("query");
  const field = input();
  const dialog = document.createElement("div");
  dialog.role = "dialog";
  if (kind === "palette") act(() => openPalette());
  else document.body.append(dialog);
  try {
    const before = run.mock.calls.length;
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter" });
      fireEvent.keyDown(field, { key: "F5" });
    });
    expect(search).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledTimes(before);
  } finally {
    dialog.remove();
    act(() => closePalette());
  }
});
test.each(["head", "attempt"] as const)(
  "a new run %s drops old lines even when the fresh log is refused",
  async (field) => {
    const { run, log } = setup();
    await open();
    await click("Open log of Build");
    const next = await createMockForgeSource("p1").run({ run: "1001" });
    if (!next.ok) throw Error();
    if (field === "head") next.value.run.headCommit = "changed";
    else next.value.run.attempt++;
    run.mockResolvedValue(next);
    log.mockResolvedValueOnce(failed("Wait", "forge_rate_limited"));
    await click("Refresh");
    expect(content()).toContain("Wait");
    expect(content()).not.toContain("Lines 49801");
  },
);
test("a vanished match leaves the previous window intact", async () => {
  const { log, search } = setup();
  await open();
  await click("Open log of Build");
  search.mockResolvedValueOnce(ok({ matches: [3], more: false }));
  log.mockResolvedValueOnce(ok(page(3, 0)));
  input().focus();
  change("x");
  await enter();
  expect(content()).toContain("match is no longer available");
  expect(content()).toContain("Lines 49801–50000");
});
test.each(["tail", "search", "earlier"] as const)(
  "a repository change during a log %s drops the response",
  async (kind) => {
    const { run, log, search } = setup();
    await open();
    const other = await createMockForgeSource("other").run({ run: "1001" });
    if (kind === "tail")
      log.mockImplementationOnce(async () => {
        run.mockResolvedValue(other);
        return ok(page(123, 1));
      });
    await click("Open log of Build");
    if (kind === "search") {
      search.mockImplementationOnce(async () => {
        run.mockResolvedValue(other);
        return ok({ matches: [123], more: false });
      });
      input().focus();
      change("x");
      await enter();
      expect(log).toHaveBeenCalledTimes(1);
    }
    if (kind === "earlier") {
      log.mockImplementationOnce(async () => {
        run.mockResolvedValue(other);
        return ok({ ...page(48801, 2), dropped: 0 });
      });
      await click("Load earlier");
      expect(log).toHaveBeenCalledTimes(2);
    }
    expect(content()).toContain("repository or item changed");
    expect(content()).not.toContain("L123");
  },
);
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
test("refresh cancels pending searches and busy ranges block concurrent reads", async () => {
  const { log, search } = setup();
  log.mockResolvedValueOnce(ok(page(2001, 1000)));
  await open();
  await click("Open log of Build");
  const earlier = () =>
    within(region()).getByRole("button", { name: "Load earlier" }) as HTMLButtonElement;
  const later = () =>
    within(region()).getByRole("button", { name: "Load later" }) as HTMLButtonElement;
  const find = () =>
    within(region()).getByRole("button", { name: "Find next" }) as HTMLButtonElement;
  const held = deferred<Outcome<Reply<"logSearch">>>();
  search.mockReturnValueOnce(held.promise);
  input().focus();
  change("a");
  await enter();
  expect([earlier().disabled, later().disabled, find().disabled]).toEqual([true, true, true]);
  log.mockResolvedValueOnce(ok(page(2001, 1000)));
  await click("Refresh log");
  await act(async () => held.resolve(ok({ matches: [4], more: false })));
  expect(content()).not.toContain("1 match");
  expect(log).toHaveBeenCalledTimes(2);
  const range = deferred<Outcome<Reply<"log">>>();
  log.mockReturnValueOnce(range.promise);
  await act(async () => {
    fireEvent.click(earlier());
    fireEvent.click(later());
  });
  expect([earlier().disabled, later().disabled, find().disabled]).toEqual([true, true, true]);
  await click("Refresh log");
  input().focus();
  await enter();
  expect(log).toHaveBeenCalledTimes(3);
  expect(search).toHaveBeenCalledTimes(1);
  await act(async () => range.resolve(ok(page(1001, 1000))));
  expect(content()).toContain("Lines 1001–3000");
});
test("the viewport draws only neighbouring lines, and rolling the window resets the selected hit", async () => {
  const { log, search } = setup();
  log.mockResolvedValueOnce(ok(page(2001, 1000))).mockResolvedValueOnce(ok(page(3001, 1000)));
  await open();
  await click("Open log of Build");
  const viewport = region().querySelector("[data-log-line]")!.parentElement!.parentElement!;
  fireEvent.scroll(viewport, { target: { scrollTop: 2400 } });
  const drawn = [...region().querySelectorAll("[data-log-line]")];
  expect(drawn).toHaveLength(48);
  expect(drawn.at(-1)?.getAttribute("data-log-line")).toBe("2132");
  search.mockResolvedValueOnce(ok({ matches: [2100, 2200], more: false }));
  input().focus();
  change("L");
  await enter();
  await click("Load later");
  input().focus();
  await enter();
  expect(document.activeElement?.getAttribute("data-log-line")).toBe("2100");
});
test("range changes clear failed search retries and a match cannot displace a pending range", async () => {
  const { log, search } = setup();
  await open();
  await click("Open log of Build");
  search
    .mockResolvedValueOnce(failed("Search failed"))
    .mockResolvedValueOnce(ok({ matches: [49000, 1], more: false }));
  input().focus();
  change("x");
  await enter();
  expect(content()).toContain("Search failed");
  await click("Load earlier");
  expect(content()).not.toContain("Search failed");
  input().focus();
  await enter();
  const range = deferred<Outcome<Reply<"log">>>();
  log.mockReturnValueOnce(range.promise);
  await click("Load earlier");
  await click("Line 1");
  expect(log).toHaveBeenCalledTimes(3);
  await act(async () => range.resolve(failed("Range failed")));
  expect(content()).toContain("Range failed");
});
test("editing the query clears matches and selection before the next jump", async () => {
  const { search, log } = setup();
  await open();
  await click("Open log of Build");
  search
    .mockResolvedValueOnce(ok({ matches: [49900], more: false }))
    .mockResolvedValueOnce(ok({ matches: [2, 49900, 49910], more: false }));
  input().focus();
  change("first");
  await enter();
  expect(content()).toContain("1 match");
  input().focus();
  change("next");
  expect(content()).not.toContain("1 match");
  log.mockResolvedValueOnce(ok(page(2, 0)));
  await enter();
  expect(content()).toContain("no longer available");
  await enter();
  expect(log).toHaveBeenCalledTimes(3);
});
test("a match cannot take focus after the view becomes stale during rendering", async () => {
  const forge = createMockForgeSource("p1");
  const current = vi.fn(() => true);
  vi.spyOn(forge, "logSearch").mockResolvedValue(ok({ matches: [49900], more: false }));
  await act(async () => {
    render(
      <ForgeContext.Provider
        value={{
          forge,
          current,
          view: { kind: "forge", project: "p1", machine: "local", tab: "runs", item: "1001" },
          redirect: vi.fn(),
          unavailable: vi.fn(),
        }}
      >
        <Log job="51" name="Build" revision={1} />
      </ForgeContext.Provider>,
    );
  });
  const field = screen.getByLabelText("Search the log");
  field.focus();
  fireEvent.change(field, { target: { value: "step" } });
  current.mockImplementation(() => !screen.queryByText("Line 49900"));
  await enter();
  expect(screen.getByText("Line 49900")).toBeTruthy();
  expect(document.activeElement).toBe(field);
});
test("a search and a range in one turn cannot race", async () => {
  const { log, search } = setup();
  await open();
  await click("Open log of Build");
  const field = input();
  field.focus();
  change("L");
  const earlier = within(region()).getByText("Load earlier");
  const pending = deferred<Outcome<Reply<"logSearch">>>();
  search.mockReturnValueOnce(pending.promise);
  await act(async () => {
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.click(earlier);
  });
  expect(log).toHaveBeenCalledTimes(1);
  await act(async () => pending.resolve(ok({ matches: [], more: false })));
  expect(content()).toContain("0 matches");
});
