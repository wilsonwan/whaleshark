import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { App } from "../App";
import { createMockDictationSource } from "../dictation/mock-source";
import { DictationProvider } from "../dictation/source";
import { createMockGitSource } from "../git/mock-source";
import { resetHistory, showView } from "../history/history";
import { initLayout } from "../layout/layout";
import { createMockSource, olderPageDelay, type ItemDraft, type Script } from "../sessions/mock";
import type { Session } from "../sessions/model";
import { getOverlays, resetOverlays } from "../shell/overlays";
import { createMockTerminalSource } from "../terminals/mock-source";
import { record } from "../terminals/test-data";
import { agentWith, allCapabilities, openSession, startApp } from "../test/agents";
import { newSessionView, renderApp, setWindowSize } from "../test/app";
import { project, session, T0 } from "../test/sessions";
import { agentItem, toolItem, userItem } from "../test/timeline";
import type { TimelineListener } from "../sessions/data";
import { initAppearance } from "../theme/appearance";
import { ownMessages } from "./MessageList";
import type { Tool, ToolStatus } from "./model";

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"],
    now: T0,
  });
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("reduced-motion"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const minute = 60_000;

const userDraft = (id: string, text = id, time = T0 - 10 * minute): ItemDraft => ({
  id,
  kind: "user",
  text,
  time,
});

function agentDraft(
  id: string,
  text: string,
  fields: Partial<{ author: string; model: string | null; streaming: boolean; time: number }> = {},
): ItemDraft {
  return {
    id,
    kind: "agent",
    author: "Claude Code",
    model: "Opus (High)",
    text,
    streaming: false,
    time: T0 - 9 * minute,
    ...fields,
  };
}

function setUp({
  items = [],
  sessions = [session("a")],
  scripts = [],
}: {
  items?: ItemDraft[];
  sessions?: Session[];
  scripts?: Script[];
} = {}) {
  const source = createMockSource({
    projects: [],
    sessions,
    timelines: { [sessions[0]!.id]: items },
    scripts,
  });
  setWindowSize(1440, 900, false);
  resetOverlays();
  resetHistory();
  initAppearance();
  initLayout();
  const commits = vi.fn();
  const result = render(
    <Profiler id="app" onRender={commits}>
      <DictationProvider source={createMockDictationSource({ ticker: () => () => {} })}>
        <App desktop={{}} source={source} git={createMockGitSource({ repositories: {} })} />
      </DictationProvider>
    </Profiler>,
  );
  return { source, commits, ...result };
}

async function open(id = "a") {
  await act(async () => {
    showView({ kind: "session", id });
    await Promise.resolve();
  });
  return screen.getByRole("region", { name: "Conversation" });
}

const nextFrame = () => act(() => vi.advanceTimersByTimeAsync(16));

/** Gives the conversation scroll sizes, since jsdom has no layout. */
function fakeScroll(region: HTMLElement, sizes: { scrollHeight: number; clientHeight: number }) {
  let top = 0;
  Object.defineProperties(region, {
    scrollHeight: { configurable: true, get: () => sizes.scrollHeight },
    clientHeight: { configurable: true, get: () => sizes.clientHeight },
    scrollTop: {
      configurable: true,
      get: () => top,
      set: (value: number) => {
        top = Math.max(0, Math.min(value, sizes.scrollHeight - sizes.clientHeight));
      },
    },
  });
}

const articles = (region: HTMLElement) => within(region).queryAllByRole("article");
const messageText = (article: HTMLElement) =>
  article.querySelector("[data-quote-body]")!.textContent;
const times = (region: HTMLElement) =>
  [...region.querySelectorAll("time")].map((element) => element.textContent);

describe("the conversation", () => {
  test("is a region named Conversation that is a tab stop, with an article per item and messages in Markdown", async () => {
    setUp({
      items: [
        userDraft("u1", "Some **bold** words\nand a second line"),
        agentDraft("a1", "Hi there"),
        { id: "t1", kind: "turn-end", outcome: "stopped", time: T0 - 8 * minute },
      ],
    });
    const region = await open();
    expect(region.tabIndex).toBe(0);
    expect(articles(region).map((item) => item.getAttribute("aria-label"))).toEqual([
      "You",
      "Claude Code",
      "Stopped",
    ]);
    const message = within(region).getByRole("article", { name: "You" });
    expect(message.querySelector("strong")?.textContent).toBe("bold");
    expect(message.querySelector("br")).not.toBeNull();
  });

  test("a message has its time, with the date when it is not from today", async () => {
    setUp({
      items: [
        userDraft("u1", "Today", new Date(2026, 2, 18, 11, 38).getTime()),
        agentDraft("a1", "Today", { time: new Date(2026, 2, 18, 11, 39).getTime() }),
        agentDraft("a2", "Last week", { time: new Date(2026, 2, 12, 9, 5).getTime() }),
      ],
    });
    const region = await open();
    expect(times(region)).toEqual(["11:38", "11:39", "12 Mar 09:05"]);
    const time = region.querySelectorAll("time")[1]!;
    expect(time.getAttribute("datetime")).toBe(new Date(2026, 2, 18, 11, 39).toISOString());
    expect(time.getAttribute("title")).toBe("Wednesday 18 March 2026, 11:39:00");
  });

  test("a change of model between agent messages is marked once, before the first from the new one", async () => {
    setUp({
      items: [
        userDraft("u1"),
        agentDraft("a1", "First"),
        agentDraft("a2", "Same model"),
        agentDraft("a3", "Other model", { model: "Sonnet" }),
        agentDraft("a4", "No model", { model: null }),
      ],
    });
    const region = await open();
    expect(within(region).queryByText("Opus (High)")).toBeNull();
    const mark = within(region).getByText("Sonnet");
    const replies = within(region).getAllByRole("article", { name: "Claude Code" });
    const follows = (a: Node, b: Node) =>
      !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(replies.map((reply) => follows(mark, reply))).toEqual([false, false, true, true]);
  });

  test("each turn end outcome, a failure linking to the session's agent in Settings", async () => {
    setUp({
      items: [
        { id: "t1", kind: "turn-end", outcome: "stopped", time: T0 },
        { id: "t2", kind: "turn-end", outcome: "interrupted", time: T0 },
        { id: "t3", kind: "turn-end", outcome: "failed", error: "Out of memory", time: T0 },
      ],
    });
    const region = await open();
    expect(within(region).getByRole("article", { name: "Stopped" }).textContent).toBe("Stopped");
    expect(within(region).getByRole("article", { name: "Interrupted" }).textContent).toBe(
      "Interrupted",
    );
    const failed = within(region).getByRole("article", { name: "Failed" });
    expect(failed.textContent).toBe("FailedOut of memoryOpen Sample agent in Settings");
    fireEvent.click(within(failed).getByRole("button", { name: "Open Sample agent in Settings" }));
    expect(getOverlays()).toMatchObject({
      settings: "agents",
      setting: { name: "agent:sample-ready" },
    });
  });

  test("shows Running below the last item while the session is working", async () => {
    const { source } = setUp({
      items: [userDraft("u1")],
      sessions: [session("a", { state: "working" })],
    });
    const region = await open();
    expect(within(region).getByText("Running")).toBeTruthy();
    act(() => source.put({ sessions: [session("a", { state: "done" })] }));
    expect(within(region).queryByText("Running")).toBeNull();
  });
});

describe("streaming", () => {
  const script: Script = {
    session: "a",
    steps: [
      {
        delay: 100,
        add: { id: "a1", kind: "agent", author: "Codex", model: null, text: "", streaming: true },
      },
      { delay: 50, append: { id: "a1", text: "Streaming " } },
      { delay: 50, append: { id: "a1", text: "in **bits**" } },
      { delay: 50, finish: "a1" },
      { delay: 0, state: "done" },
    ],
  };

  test("a message from a script grows as versions arrive", async () => {
    setUp({
      items: [userDraft("u1")],
      sessions: [session("a", { state: "working" })],
      scripts: [script],
    });
    const region = await open();
    await act(() => vi.advanceTimersByTimeAsync(166));
    expect(within(region).getByRole("article", { name: "Codex" }).textContent).toContain(
      "Streaming",
    );
    await act(() => vi.advanceTimersByTimeAsync(50));
    const message = within(region).getByRole("article", { name: "Codex" });
    expect(message.querySelector("strong")?.textContent).toBe("bits");
  });
});

test("a session removed while it streams shows the New session view, and its subscription ends", async () => {
  const { source, commits } = setUp({ items: [userDraft("u1")] });
  await open();
  source.write("a", agentDraft("a1", "Part", { streaming: true }));
  await nextFrame();
  act(() => source.remove({ sessions: ["a"] }));
  expect(screen.queryByRole("region", { name: "Conversation" })).toBeNull();
  expect(newSessionView()).toBeTruthy();
  await nextFrame();
  commits.mockClear();
  source.write("a", agentDraft("a1", "Part two", { streaming: true }));
  await nextFrame();
  expect(commits).not.toHaveBeenCalled();
});

describe("the live region", () => {
  test('says nothing for items present on open or for thinking, "<author> replied" once a message stops streaming, and the outcome of a turn end', async () => {
    const { source } = setUp({
      items: [
        userDraft("u1"),
        agentDraft("a0", "Done earlier"),
        { id: "t0", kind: "turn-end", outcome: "stopped", time: T0 },
      ],
    });
    const region = await open();
    const live = region.parentElement!.querySelector('[aria-live="polite"]')!;
    await nextFrame();
    expect(live.textContent).toBe("");
    const thinking = { id: "th", kind: "thinking", text: "Hm", time: T0 } as const;
    source.write("a", { ...thinking, streaming: true });
    await nextFrame();
    source.write("a", { ...thinking, streaming: false });
    await nextFrame();
    expect(live.textContent).toBe("");
    for (const text of ["A", "AB", "ABC"]) {
      source.write("a", agentDraft("a1", text, { author: "Codex", streaming: true }));
      await nextFrame();
    }
    expect(live.textContent).toBe("");
    source.write("a", agentDraft("a1", "ABC", { author: "Codex", streaming: false }));
    await nextFrame();
    expect(live.textContent).toBe("Codex replied");
    source.write("a", { id: "t1", kind: "turn-end", outcome: "failed", error: "Boom", time: T0 });
    await nextFrame();
    expect(live.textContent).toBe("Codex repliedFailed");
  });
});

describe("a reload", () => {
  async function openReloadable(items: ItemDraft[]) {
    const { source } = setUp({ items });
    const listeners = new Set<TimelineListener>();
    const subscribe = source.subscribeTimeline;
    vi.spyOn(source, "subscribeTimeline").mockImplementation((id, listener) => {
      listeners.add(listener);
      const stop = subscribe(id, listener);
      return () => {
        listeners.delete(listener);
        stop();
      };
    });
    const region = await open();
    const listener = (): TimelineListener => ({
      item: (item) => listeners.forEach((one) => one.item(item)),
      reload: (page) => listeners.forEach((one) => one.reload(page)),
    });
    return { source, region, listener };
  }

  test("replaces the items with its page, goes to the end and follows, and says nothing", async () => {
    const { region, listener } = await openReloadable([
      userDraft("u1", "Old question"),
      agentDraft("a1", "Old answer"),
    ]);
    const sizes = { scrollHeight: 2000, clientHeight: 500 };
    fakeScroll(region, sizes);
    region.scrollTop = 1500;
    fireEvent.wheel(region, { deltaY: -100 });
    region.scrollTop = 200;
    fireEvent.scroll(region);
    expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();

    act(() =>
      listener().reload({
        items: [userItem(10, "New question"), agentItem(11, "New answer")],
        hasOlder: false,
      }),
    );
    expect(articles(region).map(messageText)).toEqual(["New question", "New answer"]);
    expect(region.scrollTop).toBe(1500);
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();

    sizes.scrollHeight = 2400;
    act(() => listener().item(userItem(12, "Next")));
    await nextFrame();
    expect(region.scrollTop).toBe(1900);
    expect(region.parentElement!.querySelector('[aria-live="polite"]')!.textContent).toBe("");
  });

  test("an open tool line stays open when its item is still shown", async () => {
    const { region, listener } = await openReloadable([userDraft("u1")]);
    const call = toolItem(5, { kind: "command", command: "make", output: "ok", exitCode: 0 });
    act(() => listener().item(call));
    await nextFrame();
    fireEvent.click(within(region).getByRole("button", { name: /^Ran make/ }));
    act(() => listener().reload({ items: [call], hasOlder: true }));
    expect(
      within(region)
        .getByRole("button", { name: /^Ran make/ })
        .getAttribute("aria-expanded"),
    ).toBe("true");
  });
});

describe("following the end", () => {
  test("a tool revision stays before its independent notice, and notices respect scrolling", async () => {
    const tool = {
      kind: "other",
      name: "show_message",
      summary: "Check",
      input: "scrubbed",
      output: null,
    } as const;
    const { source } = setUp({ items: [toolItem(1, tool, "running")] });
    const region = await open();
    expect(within(region).queryByRole("note")).toBeNull();
    const sizes = { scrollHeight: 1500, clientHeight: 500 };
    fakeScroll(region, sizes);
    source.write("a", { kind: "notice", id: "n1", time: T0, text: "First" });
    await nextFrame();
    expect(region.scrollTop).toBe(1000);
    fireEvent.wheel(region, { deltaY: -200 });
    region.scrollTop = 400;
    fireEvent.scroll(region);
    sizes.scrollHeight = 2000;
    source.write("a", toolItem(1, { ...tool, output: "Finished", outputTruncated: true }));
    source.write("a", { kind: "notice", id: "n2", time: T0, text: "Second" });
    await nextFrame();
    expect(region.scrollTop).toBe(400);
    expect(
      [...region.querySelectorAll("[data-seq]")].map((row) => row.getAttribute("data-seq")),
    ).toEqual(["1", "2", "4"]);
    expect(
      within(region)
        .getAllByRole("note")
        .map((note) => note.textContent),
    ).toEqual(["First", "Second"]);
    const line = within(region).getByRole("button", { name: /show_message.*Check/ });
    expect(line.querySelector('[data-status="done"]')).toBeTruthy();
    expect(line.textContent).toContain("0.4s");
    fireEvent.click(line);
    const details = within(region).getByRole("region", { name: "Details" });
    expect(details.textContent).toBe("scrubbedEarlier output not shownFinished");
  });

  test('"Jump to latest" shows when the user scrolls away, gains a dot for a new item, and follows again', async () => {
    const { source } = setUp({ items: [userDraft("u1"), agentDraft("a1", "Reply")] });
    const region = await open();
    const sizes = { scrollHeight: 2000, clientHeight: 500 };
    fakeScroll(region, sizes);
    source.write("a", userDraft("u2"));
    await nextFrame();
    expect(region.scrollTop).toBe(1500);
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();

    fireEvent.wheel(region, { deltaY: -100 });
    region.scrollTop = 1000;
    fireEvent.scroll(region);
    const jump = screen.getByRole("button", { name: "Jump to latest" });
    expect(jump.querySelector("[data-new]")).toBeNull();

    sizes.scrollHeight = 2400;
    source.write("a", agentDraft("a2", "While away"));
    await nextFrame();
    expect(region.scrollTop).toBe(1000);
    expect(jump.querySelector("[data-new]")).not.toBeNull();

    fireEvent.click(jump);
    expect(region.scrollTop).toBe(1900);
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
    sizes.scrollHeight = 2600;
    source.write("a", userDraft("u3"));
    await nextFrame();
    expect(region.scrollTop).toBe(2100);
  });

  test("growth while following keeps the end in view, and a scroll back near the end follows again", async () => {
    const { source } = setUp({ items: [userDraft("u1")] });
    const region = await open();
    const sizes = { scrollHeight: 1000, clientHeight: 500 };
    fakeScroll(region, sizes);
    sizes.scrollHeight = 1200;
    source.write("a", agentDraft("a1", "Grows"));
    await nextFrame();
    expect(region.scrollTop).toBe(700);

    fireEvent.keyDown(region, { key: "PageUp" });
    region.scrollTop = 200;
    fireEvent.scroll(region);
    expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();

    fireEvent.wheel(region, { deltaY: 100 });
    region.scrollTop = 660;
    fireEvent.scroll(region);
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
  });
});

describe("older items", () => {
  function longSetUp(count: number) {
    const items = Array.from({ length: count }, (_, index) => userDraft(`u${index + 1}`));
    const result = setUp({ items });
    const fetches = vi.spyOn(result.source, "fetchTimeline");
    return { ...result, fetches };
  }

  test("near the top, fetches the page before the oldest item, one at a time, until none is older", async () => {
    const { fetches } = longSetUp(120);
    const region = await open();
    expect(articles(region)).toHaveLength(50);
    const opened = fetches.mock.calls.length;

    // jsdom has no layout: every item sits at the top of the view, so the oldest is near it.
    fakeScroll(region, { scrollHeight: 5000, clientHeight: 500 });
    fireEvent.wheel(region, { deltaY: -100 });
    fireEvent.scroll(region);
    expect(fetches.mock.calls.slice(opened)).toEqual([["a", 71]]);
    expect(screen.getByText("Loading earlier messages")).toBeTruthy();
    fireEvent.scroll(region);
    fireEvent.scroll(region);
    expect(fetches).toHaveBeenCalledTimes(opened + 1);

    await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
    expect(articles(region)).toHaveLength(100);
    expect(messageText(articles(region)[0]!)).toBe("u21");
    expect(fetches.mock.calls.at(-1)).toEqual(["a", 21]);

    await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
    expect(articles(region)).toHaveLength(120);
    expect(screen.queryByText("Loading earlier messages")).toBeNull();
    const loaded = fetches.mock.calls.length;
    fireEvent.scroll(region);
    await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
    expect(fetches).toHaveBeenCalledTimes(loaded);
  });
});

describe("times of messages", () => {
  test("follow the day when it changes while the view is open", async () => {
    vi.setSystemTime(new Date(2026, 2, 18, 23, 50));
    const { source } = setUp({
      items: [
        userDraft("u1", "Late", new Date(2026, 2, 18, 23, 30).getTime()),
        agentDraft("a1", "Before midnight", { time: new Date(2026, 2, 18, 23, 40).getTime() }),
      ],
    });
    const region = await open();
    expect(times(region)).toEqual(["23:30", "23:40"]);
    await act(() => vi.advanceTimersByTimeAsync(11 * minute));
    expect(times(region)).toEqual(["18 Mar 23:30", "18 Mar 23:40"]);
    await act(() => vi.advanceTimersByTimeAsync(9 * minute));
    source.write(
      "a",
      agentDraft("a2", "After midnight", { author: "Codex", model: null, time: Date.now() }),
    );
    await nextFrame();
    expect(times(region)).toEqual(["18 Mar 23:30", "18 Mar 23:40", "00:10"]);
  });
});

/**
  A small layout for jsdom, which has none: the column's children stack from the top, an item
  100px high and any other row 20px.
*/
function fakeLayout(region: HTMLElement, clientHeight: number) {
  const column = () => region.firstElementChild!;
  const height = (element: Element) => (element.hasAttribute("data-seq") ? 100 : 20);
  const tops = () => {
    const found = new Map<Element, number>();
    let y = 0;
    for (const child of column().children) {
      found.set(child, y);
      y += height(child);
    }
    return { found, total: y };
  };
  let top = 0;
  Object.defineProperties(region, {
    scrollHeight: { configurable: true, get: () => Math.max(tops().total, clientHeight) },
    clientHeight: { configurable: true, get: () => clientHeight },
    scrollTop: {
      configurable: true,
      get: () => top,
      set: (value: number) => {
        top = Math.max(0, Math.min(value, region.scrollHeight - clientHeight));
      },
    },
  });
  const rect = (y: number, h: number) =>
    ({ top: y, bottom: y + h, left: 0, right: 0, x: 0, y, width: 0, height: h }) as DOMRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this === region) return rect(0, clientHeight);
    const { found } = tops();
    if (found.has(this)) return rect(found.get(this)! - top, height(this));
    if (this.hasAttribute("data-body")) {
      const entry = this.closest("[data-seq]")!;
      return rect(found.get(entry)! - top, 100);
    }
    return rect(0, 0);
  });
}

describe("keeping what the user reads in place", () => {
  test("an agent message keeps its text in place when the page before it loads", async () => {
    const items = [
      userDraft("u0"),
      ...Array.from({ length: 59 }, (_, index) =>
        agentDraft(`a${index + 1}`, `Reply ${index + 1}`, { author: "Codex", model: null }),
      ),
    ];
    setUp({ items });
    const region = await open();
    expect(articles(region)).toHaveLength(50);
    fakeLayout(region, 500);
    region.scrollTop = 4000;
    fireEvent.scroll(region);
    fireEvent.wheel(region, { deltaY: -100 });
    region.scrollTop = 0;
    fireEvent.scroll(region);
    const oldest = region.querySelector<HTMLElement>('[data-seq="11"]')!;
    expect(screen.getByText("Loading earlier messages")).toBeTruthy();
    const body = oldest.querySelector<HTMLElement>("[data-body]")!;
    const before = body.getBoundingClientRect().top;

    await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
    expect(articles(region)).toHaveLength(60);
    expect(body.getBoundingClientRect().top).toBe(before);
  });
});

describe("the resize observer", () => {
  test('watches the column that appears when an empty session gets its first item, and shows "Jump to latest" only while the end is out of view', async () => {
    const observed: Element[] = [];
    let notify = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          notify = callback;
        }
        observe(element: Element) {
          observed.push(element);
        }
        disconnect() {
          observed.length = 0;
        }
      },
    );
    // With a ResizeObserver present, Base UI also reads animations, which jsdom lacks.
    Object.defineProperty(Element.prototype, "getAnimations", {
      configurable: true,
      value: () => [],
    });
    onTestFinished(() => {
      Reflect.deleteProperty(Element.prototype, "getAnimations");
    });
    const { source } = setUp();
    const region = await open();
    expect(screen.getByText("No messages yet")).toBeTruthy();
    source.write("a", userDraft("u1"));
    await nextFrame();
    const column = region.firstElementChild!;
    expect(observed).toContain(column);

    const sizes = { scrollHeight: 1000, clientHeight: 400 };
    fakeScroll(region, sizes);
    sizes.scrollHeight = 1300;
    act(() => notify());
    expect(region.scrollTop).toBe(900);

    fireEvent.wheel(region, { deltaY: -100 });
    region.scrollTop = 600;
    fireEvent.scroll(region);
    expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();
    sizes.clientHeight = 700;
    act(() => notify());
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
    sizes.clientHeight = 400;
    act(() => notify());
    expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();
  });
});

describe("tool calls in the timeline", () => {
  function toolDraft(
    id: string,
    tool: Tool,
    status: ToolStatus = "done",
    duration: number | null = 400,
  ): ItemDraft {
    return { id, kind: "tool", tool, status, duration, time: T0 };
  }
  const command = (
    line: string,
    output: string | null = null,
    exitCode: number | null = 0,
  ): Tool => ({
    kind: "command",
    command: line,
    output,
    exitCode,
  });
  const edit: Tool = {
    kind: "edit",
    changes: [
      {
        change: "modified",
        path: "src/a.ts",
        binary: false,
        hunks: [{ oldStart: 1, newStart: 1, lines: [{ kind: "added", text: "const a = 1;" }] }],
      },
    ],
  };
  const itemName = (item: HTMLElement) =>
    item.getAttribute("aria-label") ??
    item
      .querySelector('button[aria-label]:not([aria-label$=" in Changes"])')
      ?.getAttribute("aria-label") ??
    item.querySelector(".sr-only")?.textContent ??
    item.querySelector("button")!.textContent;
  const toolLine = (region: HTMLElement, name: string) =>
    articles(region).find((item) => itemName(item) === name)!;

  test("show as lines at their place, with a card of the changes after the answer", async () => {
    setUp({
      items: [
        userDraft("u1", "Go"),
        toolDraft("r1", { kind: "read", path: "src/a.ts", lines: null }),
        toolDraft("e1", edit),
        agentDraft("a1", "Done"),
      ],
    });
    const region = await open();
    expect(articles(region).map(itemName)).toEqual([
      "You",
      "Reada.ts",
      "Edita.ts",
      "Claude Code",
      "1 file changed+1",
    ]);
  });

  test("a running command from a script grows its output, then shows done", async () => {
    const script: Script = {
      session: "a",
      steps: [
        {
          delay: 100,
          add: {
            id: "c1",
            kind: "tool",
            tool: command("pnpm build", ""),
            status: "running",
            duration: null,
          },
        },
        { delay: 100, append: { id: "c1", text: "one\n" } },
        { delay: 100, append: { id: "c1", text: "two\n" } },
        { delay: 100, tool: { id: "c1", status: "done", exitCode: 0 } },
        {
          delay: 100,
          add: { id: "e1", kind: "tool", tool: edit, status: "running", duration: null },
        },
        { delay: 500, tool: { id: "e1", status: "done" } },
      ],
    };
    setUp({ sessions: [session("a", { state: "working" })], scripts: [script] });
    const region = await open();
    await act(() => vi.advanceTimersByTimeAsync(116));
    expect(toolLine(region, "Running pnpm build, running")).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(100));
    const button = within(region).getByRole("button", { name: "Running pnpm build, running" });
    act(() => button.click());
    const output = () => region.querySelector("[data-output]")!.textContent;
    expect(output()).toBe("one");
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(output()).toBe("one\ntwo");
    await act(() => vi.advanceTimersByTimeAsync(100));
    const done = within(region).getByRole("button", { name: "Ran pnpm build, done, 0.3s" });
    expect(done.getAttribute("aria-expanded")).toBe("true");
    expect(done.querySelector("[data-end]")!.textContent).toBe("0.3s");
    expect(done.querySelector("[data-status]")!.getAttribute("data-status")).toBe("done");

    await act(() => vi.advanceTimersByTimeAsync(100));
    const editing = within(region).getByRole("button", { name: /^Edit ?a.ts/ });
    expect(editing.querySelector("[data-status]")!.getAttribute("data-status")).toBe("running");
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(editing.textContent).toBe("Edita.ts");
  });

  test("a command cancelled while running stops its clock and says Cancelled", async () => {
    const { source } = setUp({ items: [toolDraft("c1", command("make", "a"), "running", null)] });
    const region = await open();
    expect(region.querySelector('[data-status="running"]')).toBeTruthy();
    act(
      () =>
        void source.write("a", toolDraft("c1", command("make", "a", null), "cancelled", 41_000)),
    );
    await nextFrame();
    const line = toolLine(region, "Cancelled make, 41s");
    expect(line.querySelector('[data-status="running"]')).toBeNull();
    expect(line.textContent).not.toContain("Ran");
    expect(line.querySelector("[data-end]")!.textContent).toBe("41s");
  });

  test('the live region says "Command failed" once when a command fails while the session is open', async () => {
    const { source } = setUp({
      items: [
        toolDraft("old", command("false", null, 1), "failed"),
        toolDraft("c1", command("pnpm build", ""), "running", null),
      ],
    });
    const region = await open();
    const live = region.parentElement!.querySelector('[aria-live="polite"]')!;
    expect(live.textContent).toBe("");
    act(
      () =>
        void source.write(
          "a",
          toolDraft("c1", command("pnpm build", "x\n", null), "running", null),
        ),
    );
    await nextFrame();
    expect(live.textContent).toBe("");
    act(
      () => void source.write("a", toolDraft("c1", command("pnpm build", "x\n", 2), "failed", 900)),
    );
    await nextFrame();
    expect(live.textContent).toBe("Command failed");
    act(
      () =>
        void source.write("a", toolDraft("c1", command("pnpm build", "x\ny\n", 2), "failed", 900)),
    );
    act(
      () =>
        void source.write(
          "a",
          toolDraft("s1", { kind: "fetch", url: "x", output: null }, "failed"),
        ),
    );
    act(() => void source.write("a", toolDraft("c2", command("ls"), "done")));
    await nextFrame();
    expect(live.textContent).toBe("Command failed");
  });

  test("open tool lines stay open while the view stays open, and start closed when it opens again", async () => {
    const items = [
      ...Array.from({ length: 60 }, (_, index) => userDraft(`u${index}`)),
      toolDraft("c1", command("pnpm test", "ok")),
    ];
    const { source } = setUp({ items });
    let region = await open();
    const button = () => within(region).getByRole("button", { name: /pnpm test/ });
    act(() => button().click());
    expect(button().getAttribute("aria-expanded")).toBe("true");
    act(
      () => void source.write("a", toolDraft("c1", command("pnpm test", "ok\nmore"), "done", 500)),
    );
    act(() => void source.write("a", userDraft("u-new")));
    await nextFrame();
    fakeScroll(region, { scrollHeight: 5000, clientHeight: 500 });
    fireEvent.wheel(region, { deltaY: -100 });
    fireEvent.scroll(region);
    await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
    expect(articles(region)).toHaveLength(62);
    expect(button().getAttribute("aria-expanded")).toBe("true");
    expect(region.querySelector("[data-output]")!.textContent).toBe("ok\nmore");

    await act(async () => showView({ kind: "new" }));
    region = await open();
    expect(button().getAttribute("aria-expanded")).toBe("false");
  });

  test("opening details while following keeps the line in place and stops following", async () => {
    setUp({ items: [userDraft("u1"), toolDraft("c1", command("pnpm test", "ok"))] });
    const region = await open();
    const sizes = { scrollHeight: 1000, clientHeight: 500 };
    fakeScroll(region, sizes);
    region.scrollTop = 500;
    const button = within(region).getByRole("button", { name: /pnpm test/ });
    sizes.scrollHeight = 1300;
    act(() => button.click());
    expect(region.scrollTop).toBe(500);
    expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();
  });

  test("opening details while following, when everything fits, keeps following", async () => {
    setUp({ items: [userDraft("u1"), toolDraft("c1", command("pnpm test", "ok"))] });
    const region = await open();
    fakeScroll(region, { scrollHeight: 400, clientHeight: 500 });
    act(() =>
      within(region)
        .getByRole("button", { name: /pnpm test/ })
        .click(),
    );
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
  });
});

describe("in the app with real timers", () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  test("compactions show at their place and announce nothing", async () => {
    const { source } = startApp({
      sessions: [session("a", { state: "done" })],
      agents: [agentWith("sample-ready", allCapabilities)],
    });
    source.write("a", { id: "u", kind: "user", text: "Hello", time: T0 });
    source.write("a", {
      id: "c",
      kind: "compaction",
      time: T0,
      status: "running",
      automatic: false,
      tokensBefore: null,
      tokensAfter: null,
    });
    await openSession();
    const conversation = () => screen.getByRole("region", { name: "Conversation" });
    await waitFor(() =>
      expect(conversation().querySelector("[data-words]")?.textContent).toBe(
        "Compacting the conversation",
      ),
    );
    source.write("a", {
      id: "c",
      kind: "compaction",
      time: T0,
      status: "done",
      automatic: false,
      tokensBefore: 90_000,
      tokensAfter: 10_000,
    });
    await waitFor(() =>
      expect(within(conversation()).getByText("90,000 → 10,000 tokens")).toBeTruthy(),
    );
    await act(async () => {});
    for (const region of document.querySelectorAll("[aria-live]")) {
      expect(region.textContent).not.toMatch(/ompact/);
    }
  });

  test("a session's changed files show their paths from its project folder or its worktree", async () => {
    const editOf = (path: string): ItemDraft => ({
      id: "e1",
      kind: "tool",
      tool: {
        kind: "edit",
        changes: [
          {
            change: "modified",
            path,
            binary: false,
            hunks: [{ oldStart: 1, newStart: 1, lines: [{ kind: "added", text: "x" }] }],
          },
        ],
      },
      status: "done",
      duration: 400,
      time: T0,
    });
    const answer = agentDraft("m1", "Done.", { time: T0 + 1 });
    const worktreeFolder = "/home/dev/.whaleshark/worktrees/w";
    const source = createMockSource({
      projects: [project("p1", "notes", "/work/notes")],
      sessions: [
        session("a", { project: "p1", title: "In the project" }),
        session("w", {
          project: "p1",
          title: "In a worktree",
          worktree: { branch: "ws/topic", state: "ready" },
        }),
      ],
      timelines: {
        a: [editOf("/work/notes/src/notes.js"), answer],
        w: [editOf(worktreeFolder + "/src/notes.js"), answer],
      },
    });
    renderApp({ source });
    const shownPaths = () =>
      [...document.querySelectorAll("[data-column] article bdi")].map((path) => path.textContent);
    act(() => showView({ kind: "session", id: "a" }));
    await waitFor(() => expect(shownPaths()).toEqual(["src/notes.js"]));
    expect(screen.getByTitle("/work/notes/src/notes.js")).toBeTruthy();
    act(() => showView({ kind: "session", id: "w" }));
    await waitFor(() => expect(shownPaths()).toEqual(["src/notes.js"]));
    expect(screen.getByTitle(worktreeFolder + "/src/notes.js")).toBeTruthy();
  });

  test("stopping one persistent job leaves the other job and regular shell alone", async () => {
    const source = createMockSource({
      projects: [project("p1")],
      sessions: [session("s1")],
      timelines: { s1: [userDraft("u1")] },
    });
    const terminals = createMockTerminalSource(source, [
      record({ job: "Web", startedBy: "agent" }),
      record({ id: "t2", job: "Server", startedBy: "agent" }),
      record({ id: "t3" }),
    ]);
    renderApp({ source, terminals });
    await openSession("s1");
    fireEvent.click(await screen.findByRole("button", { name: "Stop Web" }));
    await screen.findByRole("button", { name: "Stop Server" });
    expect(screen.queryByRole("button", { name: "Stop Web" })).toBeNull();
    const result = await terminals("local", 0, "s1").list();
    expect(result.ok && result.value.terminals.map((t) => t.id)).toEqual(["t2", "t3"]);
  });

  describe("your messages", () => {
    test("ownMessages keeps what the person typed, newest first", () => {
      const items = [
        userItem(1, "first"),
        agentItem(2),
        userItem(3, "from a schedule", { automatic: "Nightly" }),
        userItem(4, "from another session", { from: { session: "b" } }),
        userItem(5, "second"),
      ];
      expect(ownMessages(items).map((item) => item.text)).toEqual(["second", "first"]);
    });

    test("lists the person's messages, twenty at a time, and a click goes to one", async () => {
      const drafts: ItemDraft[] = [];
      for (let index = 1; index <= 25; index++) {
        drafts.push(userDraft(`u${index}`, `Question ${index}`));
        drafts.push(agentDraft(`a${index}`, `Answer ${index}`, { model: null }));
      }
      drafts.push({
        id: "auto",
        kind: "user",
        text: "Sent by a schedule",
        automatic: "Nightly",
        time: T0 - minute,
      });
      const source = createMockSource({
        projects: [project("p1")],
        sessions: [session("a")],
        timelines: { a: drafts },
      });
      const { user } = renderApp({ source });
      await act(async () => showView({ kind: "session", id: "a" }));
      const conversation = await screen.findByRole("region", { name: "Conversation" });
      await within(conversation).findByText("Answer 25");
      await user.click(screen.getByRole("button", { name: "Your messages" }));
      const popup = await screen.findByRole("dialog", { name: "Your messages" });
      const listed = () =>
        within(popup)
          .getAllByRole("listitem")
          .map((item) => item.querySelector("span")?.textContent);
      expect(listed()).toHaveLength(20);
      expect(listed()[0]).toBe("Question 25");
      expect(within(popup).queryByText("Sent by a schedule")).toBeNull();
      await user.click(within(popup).getByRole("button", { name: "Show earlier messages" }));
      await waitFor(() => expect(listed()).toHaveLength(25));
      expect(listed().at(-1)).toBe("Question 1");
      expect(within(popup).queryByRole("button", { name: "Show earlier messages" })).toBeNull();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
      fireEvent.click(within(popup).getByText("Question 3").closest("button")!);
      await waitFor(() =>
        expect(screen.queryByRole("dialog", { name: "Your messages" })).toBeNull(),
      );
      const target = conversation.querySelector("[data-target]");
      expect(target?.textContent).toContain("Question 3");
      await act(async () => vi.advanceTimersByTime(1000));
      expect(conversation.querySelector("[data-target]")).toBe(target);
      await act(async () => vi.advanceTimersByTime(1000));
      expect(conversation.querySelector("[data-target]")).toBeNull();
    });

    test("says so when there is no message of the person's", async () => {
      const source = createMockSource({ projects: [project("p1")], sessions: [session("a")] });
      const { user } = renderApp({ source });
      await act(async () => showView({ kind: "session", id: "a" }));
      await user.click(await screen.findByRole("button", { name: "Your messages" }));
      expect(await screen.findByText("You have not sent a message yet")).toBeTruthy();
    });
  });
});
