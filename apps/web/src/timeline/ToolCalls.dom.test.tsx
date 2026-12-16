import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { App } from "../App";
import { createMockDictationSource } from "../dictation/mock-source";
import { DictationProvider } from "../dictation/source";
import { createMockGitSource } from "../git/mock-source";
import { resetHistory, showView } from "../history/history";
import { initLayout } from "../layout/layout";
import { createMockSource, olderPageDelay, type ItemDraft, type Script } from "../sessions/mock";
import type { Session } from "../sessions/model";
import { resetOverlays } from "../shell/overlays";
import { setWindowSize } from "../test/app";
import { session, T0 } from "../test/sessions";
import { initAppearance } from "../theme/appearance";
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

const userDraft = (id: string, text = id): ItemDraft => ({ id, kind: "user", text, time: T0 });

const agentDraft = (id: string, text: string): ItemDraft => ({
  id,
  kind: "agent",
  author: "Claude Code",
  model: "Opus (High)",
  text,
  streaming: false,
  time: T0,
});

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

function setUp({
  items = [],
  sessions = [session("a")],
  scripts = [],
}: { items?: ItemDraft[]; sessions?: Session[]; scripts?: Script[] } = {}) {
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
const itemName = (item: HTMLElement) =>
  item.getAttribute("aria-label") ??
  item
    .querySelector('button[aria-label]:not([aria-label$=" in Changes"])')
    ?.getAttribute("aria-label") ??
  item.querySelector(".sr-only")?.textContent ??
  item.querySelector("button")!.textContent;
const toolLine = (region: HTMLElement, name: string) =>
  articles(region).find((item) => itemName(item) === name)!;
const entry = (region: HTMLElement, name: string) =>
  toolLine(region, name).closest<HTMLElement>("[data-seq]")!;

describe("tool calls in the timeline", () => {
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

  test("consecutive tool lines sit 4px apart, and a tool line and a message 16px", async () => {
    setUp({
      items: [
        agentDraft("a1", "Looking"),
        toolDraft("c1", command("make")),
        toolDraft("c2", command("ls")),
        toolDraft("e1", edit),
        toolDraft("c3", command("pwd")),
        agentDraft("a2", "Found"),
        toolDraft("r1", { kind: "read", path: "c.ts", lines: null }),
      ],
    });
    const region = await open();
    const tight = (name: string) => {
      const { classList } = entry(region, name);
      return classList.contains("-mt-[12px]") || classList.contains("-mt-3");
    };
    expect(tight("Ran make, done, 0.4s")).toBe(false);
    expect(tight("Ran ls, done, 0.4s")).toBe(true);
    expect(tight("Edita.ts")).toBe(true);
    expect(tight("Ran pwd, done, 0.4s")).toBe(true);
    expect(tight("Readc.ts")).toBe(false);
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

  test("a call added as running and done in the same frame is drawn once, as done", async () => {
    const { source, commits } = setUp({ items: [userDraft("u1")] });
    const region = await open();
    await nextFrame();
    commits.mockClear();
    act(() => {
      source.write("a", toolDraft("c1", command("make"), "running", null));
      source.write("a", toolDraft("c1", command("make"), "done", 1200));
    });
    await nextFrame();
    expect(commits).toHaveBeenCalledTimes(1);
    expect(toolLine(region, "Ran make, done, 1.2s")).toBeTruthy();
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
