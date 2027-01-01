import { folderCommandId } from "../commands";
import { writeSavedSetting } from "../saved-settings/store";
import { FitAddon } from "@xterm/addon-fit";
import { connectedState, fakeServer, result } from "../test/server";
import { ok, failed, type ConnectionStatus } from "../sessions";
import { record } from "./test-data";
import { tooMuchPaste } from "./input";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { createMockSource } from "../sessions/mock";
import { openSession } from "../test/git";
import { deferred } from "../test/agents";
import { renderApp, setWindowSize } from "../test/app";
import { project, session } from "../test/sessions";
import { createMockTerminalSource } from "./mock-source";
import type { TerminalPort } from "./source";
import { getLayout, layoutStorageKey } from "../layout/layout";
import { commandById, runCommand } from "../commands/registry";
import { getOverlays } from "../shell/overlays";
import { showToolsTab } from "../shell";
import { restoreRealTimers } from "../test/timers";
import { useFastClock } from "../test/fast-clock";
import { layOutTabs } from "../test/tab-widths";
import tokens from "../theme/tokens.css?raw";

beforeAll(() => import("./Screen"));
beforeEach(useFastClock);
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});
afterEach(() => {
  restoreRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function nextFrame() {
  act(() => {
    vi.advanceTimersToNextFrame();
  });
}

const button = (name: string) => screen.getByRole("button", { name });
const tab = (name: string) => screen.getByRole("tab", { name });
const toggle = () => button("Bottom pane");
const input = () => document.querySelector<HTMLTextAreaElement>("[data-terminal-input]")!;
const ready = async (name = "Terminal 1") => {
  await waitFor(() => {
    expect(input()?.getAttribute("aria-label")).toBe(name);
    expect(screen.queryByText("Attaching…")).toBeNull();
  });
  return input();
};
async function start(commands?: { name: string; line: string }[]) {
  const source = createMockSource({
    projects: [{ ...project("p1"), ...(commands && { commands }) }],
    sessions: [
      session("s1"),
      session("s2"),
      session("s3", { archivedAt: 1 }),
      session("s4", { worktree: { branch: "work", state: "removed" } }),
    ],
  });
  const terminals = createMockTerminalSource(source);
  const app = renderApp({ source, terminals });
  await openSession("s1");
  return { ...app, source, terminals, port: terminals("local", 0, "s1") };
}
test("editing the first line of a long draft keeps Send with the editor above the terminal", async () => {
  const { user } = await start();
  await act(async () => setWindowSize(960, 540));
  await user.click(toggle());
  await ready();
  const editor = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  await user.click(editor);
  const draft = "line\n".repeat(9) + "last";
  await user.paste(draft);
  await user.keyboard("{Control>}{Home}{/Control}Edit {Control>}{End}{/Control}");
  expect(editor.value).toBe("Edit " + draft);
  expect(editor.selectionStart).toBe(editor.value.length);
  const surface = editor.parentElement!.parentElement!;
  expect(surface.className).toContain("var(--composer-height)");
  expect(surface.contains(button("Send"))).toBe(true);
  const column = editor.closest("[data-column]")!;
  expect(column.parentElement!.className).toContain("overflow-y-auto");
  expect(column.parentElement!.className).toContain("[--composer-height:45cqh]");
  expect(column.parentElement!.className).toContain("flex-col-reverse");
});

const buildKeys = "{Control>}{Shift>}u{/Shift}{/Control}";
const bindBuild = () =>
  act(() =>
    writeSavedSetting("keyboard.shortcuts", {
      [folderCommandId("local", "Build")]: "Ctrl+Shift+U",
    }),
  );

test("a folder key and palette command only work while repository approval is current", async () => {
  const { user, source, port } = await start();
  bindBuild();
  const command = { name: "Build", line: "make" };
  const update = (state: "pending" | "approved" | "changed") =>
    act(() =>
      source.put({
        projects: [{ ...project("p1"), repositoryDefaults: { commands: [{ command, state }] } }],
      }),
    );
  update("pending");
  await user.keyboard(buildKeys);
  expect(getLayout().state.bottom).toBe(false);
  update("approved");
  await user.keyboard(buildKeys);
  await ready("Build");
  await user.click(toggle());
  update("changed");
  await user.keyboard(buildKeys);
  expect(getLayout().state.bottom).toBe(false);
  expect(await port.list()).toMatchObject({
    value: { terminals: [{ command, state: "running" }] },
  });
});

test("a folder key focuses a running command and clearing it leaves the terminal alone", async () => {
  const build = { name: "Build", line: "make" };
  const { user, port } = await start([build]);
  bindBuild();
  for (const init of [{ repeat: true }, { isComposing: true }, { keyCode: 229 }])
    fireEvent.keyDown(document.body, { key: "u", ctrlKey: true, shiftKey: true, ...init });
  expect(getLayout().state.bottom).toBe(false);
  await user.keyboard(buildKeys);
  await ready("Build");
  await waitFor(() => expect(document.activeElement).toBe(input()));
  await user.click(button("New terminal"));
  await ready();
  await user.keyboard(buildKeys);
  await ready("Build");
  expect(await port.list()).toMatchObject({
    value: { terminals: [{ command: build }, { name: "Terminal 1" }] },
  });
  await user.click(toggle());
  act(() => writeSavedSetting("keyboard.shortcuts", {}));
  await user.keyboard(buildKeys);
  expect(getLayout().state.bottom).toBe(false);
  expect(await port.list()).toMatchObject({
    value: { terminals: [{ command: build, state: "running" }, { name: "Terminal 1" }] },
  });
  expect(button("Terminal commands")).toBeTruthy();
});

test("a folder key resolves the command from each open session and skips unrelated folders", async () => {
  const build = { name: "Build", line: "make" };
  const other = { ...build, line: "make site" };
  const source = createMockSource({
    projects: [
      { ...project("p1"), commands: [build] },
      { ...project("p2"), commands: [other] },
      project("p3"),
    ],
    sessions: [
      session("s1"),
      session("s2", { worktree: { branch: "topic", state: "ready" } }),
      session("site", { project: "p2" }),
      session("empty", { project: "p3" }),
    ],
  });
  const terminals = createMockTerminalSource(source);
  const { user } = renderApp({ source, terminals });
  bindBuild();
  for (const [id, command] of [
    ["s1", build],
    ["s2", build],
    ["site", other],
  ] as const) {
    await openSession(id);
    fireEvent.keyDown(document.body, { key: "u", ctrlKey: true, shiftKey: true });
    await ready("Build");
    expect(await terminals("local", 0, id).list()).toMatchObject({
      value: { terminals: [{ command }] },
    });
    await user.click(toggle());
  }
  await openSession("empty");
  await user.keyboard(buildKeys);
  expect(getLayout().state.bottom).toBe(false);
});

test("a shortcut skips archived sessions and removed worktrees", async () => {
  const { user } = await start([{ name: "Test", line: "make test" }]);
  act(() =>
    writeSavedSetting("keyboard.shortcuts", { [folderCommandId("local", "Test")]: "Ctrl+Shift+U" }),
  );
  for (const id of ["s3", "s4"]) {
    await openSession(id);
    await user.keyboard("{Control>}{Shift>}u{/Shift}{/Control}");
    expect(getLayout().state.bottom).toBe(false);
  }
});

test("the terminal menu and palette open the same command without an extra shell", async () => {
  const command = { name: "Build site", line: "make site" };
  const { user, port } = await start([command]);
  act(() =>
    writeSavedSetting("keyboard.shortcuts", {
      [folderCommandId("local", command.name)]: "Ctrl+Shift+U",
    }),
  );
  await user.click(button("Terminal commands"));
  const item = await screen.findByRole("menuitem", { name: /Build site/ });
  expect(item.textContent).toContain("Ctrl+Shift+U");
  await user.click(item);
  await ready(command.name);
  await user.click(button("New terminal"));
  await ready("Terminal 1");
  await user.click(toggle());
  await user.keyboard("{Control>}k{/Control}");
  const option = await screen.findByRole("option", { name: /Build site/ });
  expect(option.textContent).toContain("Ctrl+Shift+U");
  await user.click(option);
  await ready(command.name);
  expect(await port.list()).toMatchObject({
    value: { terminals: [{ command }, { name: "Terminal 1" }] },
  });
});
test.each(["list", "create"])("terminal commands wait for the %s reply", async (operation) => {
  const command = { name: "Build site", line: "make site" };
  const source = createMockSource({
    projects: [{ ...project("p1"), commands: [command] }],
    sessions: [session("s1")],
  });
  const port = createMockTerminalSource(source)("local", 0, "s1");
  const reply = deferred<void>();
  const { user } = renderApp({
    source,
    terminals: () => ({
      ...port,
      list: async () => {
        if (operation === "list") await reply.promise;
        return port.list();
      },
      create: async (size, saved) => {
        if (operation === "create") await reply.promise;
        return port.create(size, saved);
      },
    }),
  });
  await openSession("s1");
  await user.click(toggle());
  await user.keyboard("{Control>}k{/Control}");
  const palette = within(await screen.findByRole("dialog", { name: "Command palette" }));
  expect(palette.queryByRole("option", { name: /Build site/ })).toBeNull();
  expect(runCommand(commandById("terminal.new"))).toBe(false);
  await act(async () => reply.resolve());
  await user.click(await palette.findByRole("option", { name: /Build site/ }));
  await ready(command.name);
  expect(await port.list()).toMatchObject({
    value: { terminals: [{ name: "Terminal 1" }, { command }] },
  });
});
test("using a command in one folder leaves another folder's palette in its own order", async () => {
  const build = { name: "Build site", line: "make site" };
  const check = { name: "Check site", line: "make check" };
  const source = createMockSource({
    projects: [
      { ...project("p1"), commands: [build, check] },
      { ...project("p2"), commands: [build, check] },
    ],
    sessions: [session("s1"), session("s2", { project: "p2" })],
  });
  const { user } = renderApp({ source, terminals: createMockTerminalSource(source) });
  await openSession("s1");
  await user.keyboard("{Control>}k{/Control}");
  await user.click(await screen.findByRole("option", { name: /Check site/ }));
  await ready(check.name);
  await user.click(toggle());
  await openSession("s2");
  await user.keyboard("{Control>}k{/Control}");
  const palette = await screen.findByRole("dialog", { name: "Command palette" });
  await user.keyboard(">");
  await waitFor(() =>
    expect(within(palette).getAllByRole("option")[0]?.textContent).toContain(build.name),
  );
});
test.each(["list", "create"] as const)(
  "retrying a failed %s starts the same command",
  async (operation) => {
    const command = { name: "Test", line: "make test" };
    const { user, port, terminals } = await start([command]);
    terminals.fail(operation, { message: "Cannot start" });
    await user.click(button("Terminal commands"));
    await user.click(await screen.findByRole("menuitem", { name: /Test/ }));
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    await ready(command.name);
    expect(await port.list()).toMatchObject({ value: { terminals: [{ command }] } });
  },
);
test("the shell warning stays with the affected terminal tab", async () => {
  const { user, port, terminals } = await start();
  const warning = "Git Bash is no longer installed. Using Automatic (PowerShell 7).";
  await port.create({ cols: 80, rows: 24 });
  terminals.change("sample-1", { shellWarning: warning });
  await user.click(toggle());
  await ready();
  expect(screen.getByText(warning).getAttribute("role")).toBe("status");
  await user.click(button("New terminal"));
  await ready("Terminal 2");
  expect(screen.queryByText(warning)).toBeNull();
  await user.click(tab("Terminal 1"));
  await ready();
  expect(screen.getByText(warning)).toBeTruthy();
});
test("the terminal starts once when the pane opens, attaches and gives the focus back", async () => {
  const { user } = await start();
  await user.click(toggle());
  await ready();
  expect(document.activeElement).toBe(input());
  expect(screen.getByRole("tablist", { name: "Terminals" })).toBeTruthy();
  expect(tab("Terminal 1").getAttribute("aria-selected")).toBe("true");
  fireEvent.keyDown(input(), { key: "`", ctrlKey: true });
  expect(document.activeElement).toBe(toggle());
});
test("the terminal keeps the keys of the shell", async () => {
  const { user } = await start();
  await user.click(toggle());
  await ready();
  for (const key of ["c", "k", "b", "n", "p", "d"]) {
    fireEvent.keyDown(input(), {
      key,
      keyCode: key.toUpperCase().charCodeAt(0),
      ctrlKey: true,
      shiftKey: key === "d",
    });
  }
  fireEvent.keyDown(input(), { key: "Escape", keyCode: 27 });
  expect(getLayout().state.sidebar).toBe(true);
  expect(getOverlays().palette).toBe(false);
});
test("closing a terminal asks first, unless that is turned off", async () => {
  const { user } = await start();
  await user.click(toggle());
  await ready();
  await user.click(button("Close Terminal 1"));
  const dialog = screen.getByRole("dialog", { name: "Close Terminal 1?" });
  await waitFor(() => expect(document.activeElement).toBe(button("Cancel")));
  expect(dialog.textContent).toContain("Its shell and anything running in it will be stopped.");
  fireEvent.keyDown(button("Cancel"), { key: "`", ctrlKey: true });
  expect(getLayout().state.bottom).toBe(true);
  await user.click(within(dialog).getByText("Close"));
  await waitFor(() => expect(screen.queryByRole("tablist", { name: "Terminals" })).toBeNull());
  writeSavedSetting("ask.closeTerminal", false);
  await user.click(button("New terminal"));
  await ready();
  await user.click(button("Close Terminal 1"));
  expect(screen.queryByRole("dialog", { name: "Close Terminal 1?" })).toBeNull();
  await waitFor(() => expect(screen.queryByRole("tablist", { name: "Terminals" })).toBeNull());
});
describe("closing a terminal by its key", () => {
  const closeByKey = () => fireEvent.keyDown(document.activeElement!, { key: "j", altKey: true });
  const answer = async (name: string) => {
    const dialog = await screen.findByRole("dialog", { name: /^Close Terminal/ });
    await waitFor(() => expect(document.activeElement).toBe(button("Cancel")));
    fireEvent.click(within(dialog).getByText(name));
  };
  const message = () => screen.getByRole("textbox", { name: "Message" });
  async function pass(frames: number) {
    for (let i = 0; i < frames; i++) await act(async () => void vi.advanceTimersToNextFrame());
  }
  /** Session `s1` with this many terminals and the focus in the last, and an answer to a close that takes `ms`. */
  async function opened(count: number, ms = 0) {
    writeSavedSetting("keyboard.shortcuts", { "terminal.close": "Alt+J" });
    const source = createMockSource({ projects: [project("p1")], sessions: [session("s1")] });
    const terminals = createMockTerminalSource(source);
    const app = renderApp({
      source,
      terminals: (...place) => {
        const port = terminals(...place);
        const close: TerminalPort["close"] = async (id) => {
          if (ms) await new Promise((done) => setTimeout(done, ms));
          return port.close(id);
        };
        return { ...port, close };
      },
    });
    await openSession("s1");
    await app.user.click(toggle());
    await ready();
    for (let i = 2; i <= count; i++) {
      await app.user.click(button("New terminal"));
      await ready("Terminal " + i);
    }
    await waitFor(() => expect(document.activeElement).toBe(input()));
    return { ...app, terminals };
  }

  test.each([
    { asks: true, ms: 0 },
    { asks: true, ms: 3000 },
    { asks: false, ms: 0 },
    { asks: false, ms: 3000 },
  ])(
    "the next terminal gets the focus, and after the last one the message box: $asks, $ms ms",
    async ({ asks, ms }) => {
      await opened(2, ms);
      writeSavedSetting("ask.closeTerminal", asks);
      closeByKey();
      if (asks) await answer("Close");
      await pass(300);
      expect(input().getAttribute("aria-label")).toBe("Terminal 1");
      expect(document.activeElement).toBe(input());
      closeByKey();
      if (asks) await answer("Close");
      await pass(300);
      expect(screen.queryByRole("tablist", { name: "Terminals" })).toBeNull();
      expect(document.activeElement).toBe(message());
    },
  );

  test.each([
    { layout: "narrow", asks: true, tab: "changes" },
    { layout: "narrow", asks: false, tab: null },
    { layout: "full width", asks: true, tab: null },
    { layout: "full width", asks: false, tab: "changes" },
  ])(
    "while the tools pane covers the conversation, it gets the focus: $layout, $asks, $tab",
    async ({ layout, asks, tab }) => {
      // jsdom does not implement inert.
      const { value: focus } = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "focus") as {
        value: (this: HTMLElement, options?: FocusOptions) => void;
      };
      vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (
        this: HTMLElement,
        options,
      ) {
        if (!this.closest("[inert]")) focus.call(this, options);
      });
      const { user } = await opened(2);
      writeSavedSetting("ask.closeTerminal", asks);
      await user.click(button("Tools pane"));
      if (tab === "changes") act(() => showToolsTab(tab));
      if (layout === "narrow") await act(async () => setWindowSize(900));
      else await user.click(button("Make wide"));
      const main = screen.getByRole("main", { hidden: true });
      expect(main.hasAttribute("inert")).toBe(true);
      await user.click(input());
      closeByKey();
      if (asks) await answer("Close");
      await pass(300);
      expect(input().getAttribute("aria-label")).toBe("Terminal 1");
      expect(document.activeElement).toBe(input());
      closeByKey();
      if (asks) await answer("Close");
      await pass(300);
      expect(screen.queryByRole("tablist", { name: "Terminals" })).toBeNull();
      const tools = screen.getByRole("complementary", { name: "Tools" });
      expect(document.activeElement).toBe(
        tab
          ? within(tools).getByRole("tab", { selected: true })
          : tools.querySelector("[data-tab-list] button"),
      );
      expect(main.hasAttribute("tabindex")).toBe(false);
    },
  );

  test("Cancel leaves the focus in the terminal", async () => {
    await opened(1);
    closeByKey();
    await answer("Cancel");
    await pass(100);
    expect(document.activeElement).toBe(input());
  });

  test("from the message box the focus stays there", async () => {
    const { user } = await opened(2);
    await user.click(message());
    closeByKey();
    await answer("Close");
    await pass(100);
    expect(input().getAttribute("aria-label")).toBe("Terminal 1");
    expect(document.activeElement).toBe(message());
  });

  test("a next terminal that cannot be typed in leaves the focus in the message box", async () => {
    const { terminals } = await opened(2);
    act(() => terminals.change("sample-1", { state: "lost" }));
    closeByKey();
    await answer("Close");
    await pass(100);
    expect(screen.getByText(/^This terminal was lost/)).toBeTruthy();
    expect(document.activeElement).toBe(message());
  });
});
test("the terminal passes the shortcuts of the app on", async () => {
  const { user } = await start();
  await user.click(toggle());
  await ready();
  fireEvent.keyDown(input(), { key: "b", ctrlKey: true, altKey: true });
  expect(getLayout().state.tools).toBe(true);
  fireEvent.keyDown(input(), { key: "f", ctrlKey: true, shiftKey: true });
  expect(screen.getByRole("searchbox", { name: "Name, or words in a file" })).toBeTruthy();
  fireEvent.keyDown(input(), { key: "g", ctrlKey: true, shiftKey: true });
  expect(tab("Git").getAttribute("aria-selected")).toBe("true");
  fireEvent.keyDown(input(), { key: ",", ctrlKey: true });
  expect(getOverlays().settings).toBe("general");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(getOverlays().settings).toBeNull());
});
test("New opens a hidden pane, keys go round the terminals, and each session keeps its terminal and its tab", async () => {
  await start();
  fireEvent.keyDown(window, { key: "~", code: "Backquote", shiftKey: true, ctrlKey: true });
  await ready();
  expect(screen.getAllByRole("tab")).toHaveLength(1);
  fireEvent.keyDown(input(), { key: "~", code: "Backquote", shiftKey: true, ctrlKey: true });
  await ready("Terminal 2");
  fireEvent.keyDown(input(), { key: "PageDown", ctrlKey: true });
  await ready();
  fireEvent.keyDown(input(), { key: "PageUp", ctrlKey: true });
  await ready("Terminal 2");
  fireEvent.keyDown(input(), { key: "e", shiftKey: true, ctrlKey: true });
  expect(tab("Files").getAttribute("aria-selected")).toBe("true");
  await openSession("s2");
  await waitFor(() => expect(screen.queryByRole("tablist", { name: "Terminals" })).toBeNull());
  await openSession("s1");
  await ready("Terminal 2");
  expect(tab("Files").getAttribute("aria-selected")).toBe("true");
});
test("a session in the archive or without its worktree gets no new terminal", async () => {
  await start();
  act(() => void runCommand(commandById("terminal.new")));
  await ready();
  await openSession("s3");
  expect(commandById("terminal.new").available()).toBe(false);
  await openSession("s4");
  const pane = await screen.findByRole("region", { name: "Bottom pane" });
  expect(within(pane).queryByRole("button", { name: "New terminal" })).toBeNull();
  expect(within(pane).getByText("This session's worktree was removed.")).toBeTruthy();
});
test("restoring a pane, list and create errors, retry, attach failure and loss", async () => {
  localStorage.setItem(layoutStorageKey, JSON.stringify({ bottom: true }));
  const { terminals, user } = await start();
  expect(await screen.findByText("This session has no terminal.")).toBeTruthy();
  expect(screen.queryByRole("tablist", { name: "Terminals" })).toBeNull();
  terminals.fail("create", { message: "No more shells", code: "too_many_terminals" });
  await user.click(button("Start a terminal"));
  expect(screen.getByText("No more shells")).toBeTruthy();
  expect(screen.queryByText("This session has no terminal.")).toBeNull();
  expect(screen.getByText("Could not start a terminal. No more shells")).toBeTruthy();
  terminals.fail("attach", { message: "Attachment limit" });
  await user.click(button("Try again"));
  expect(await screen.findByText("Attachment limit")).toBeTruthy();
  await user.click(button("Try again"));
  await ready();
  act(() => terminals.change("sample-1", { state: "lost" }));
  expect(tab("Terminal 1, lost")).toBeTruthy();
  expect(screen.getByText("This terminal was lost when the terminal host stopped.")).toBeTruthy();
  expect(input()).toBeNull();
  act(() => terminals.change("sample-1", { state: "running" }));
  await ready();
  await user.click(toggle());
  terminals.fail("list", { message: "Unavailable" });
  await user.click(toggle());
  expect(screen.getByText("Unavailable")).toBeTruthy();
  await user.click(button("Try again"));
  await ready();
});
test("a refused start is no longer said after another terminal is chosen, which gets the keyboard, or one is closed", async () => {
  const { terminals, user } = await start();
  await user.click(toggle());
  await ready();
  await user.click(button("New terminal"));
  await ready("Terminal 2");
  const refuse = async () => {
    terminals.fail("create", { message: "Close one first", code: "too_many_terminals" });
    await user.click(button("New terminal"));
    expect(await screen.findByText("Close one first")).toBeTruthy();
  };
  await refuse();
  await user.click(tab("Terminal 1"));
  await ready();
  expect(document.activeElement).toBe(input());
  expect(screen.queryByText("Close one first")).toBeNull();
  await refuse();
  await user.click(button("Close Terminal 2"));
  await user.click(within(screen.getByRole("dialog")).getByText("Close"));
  await waitFor(() => expect(screen.queryByRole("tab", { name: "Terminal 2" })).toBeNull());
  expect(screen.queryByText("Close one first")).toBeNull();
  terminals.fail("create", { message: "No shell", code: "terminals_unavailable" });
  await user.click(button("New terminal"));
  await user.click(button("Close Terminal 1"));
  await user.click(within(screen.getByRole("dialog")).getByText("Close"));
  await waitFor(() => expect(screen.queryByRole("tab", { name: "Terminal 1" })).toBeNull());
  expect(screen.getByText("No shell")).toBeTruthy();
});
test("a terminal chosen while a start is on its way gets the keyboard, also when the start is refused", async () => {
  const source = createMockSource({ projects: [project("p1")], sessions: [session("s1")] });
  const terminals = createMockTerminalSource(source);
  let refuse: (() => void) | undefined;
  let holds = false;
  const { user } = renderApp({
    source,
    terminals: (...place) => {
      const port: TerminalPort = terminals(...place);
      return {
        ...port,
        create: (size) =>
          holds
            ? new Promise((done) => {
                refuse = () => done(failed("Close one first", "too_many_terminals"));
              })
            : port.create(size),
      };
    },
  });
  await openSession("s1");
  await user.click(toggle());
  await ready();
  await user.click(button("New terminal"));
  await ready("Terminal 2");
  holds = true;
  await user.click(button("New terminal"));
  await user.click(tab("Terminal 1"));
  await ready();
  await act(async () => refuse?.());
  expect(screen.getByText("Close one first")).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(input()));
});
test("terminals whose names do not fit are chosen from a menu, and get the keyboard", async () => {
  const { user } = await start();
  await user.click(toggle());
  await ready();
  await user.click(button("New terminal"));
  await ready("Terminal 2");
  layOutTabs({ bar: 130, tab: () => 90 });
  await user.click(button("New terminal"));
  await ready("Terminal 3");
  expect(within(screen.getByRole("tablist", { name: "Terminals" })).getAllByRole("tab")).toEqual([
    tab("Terminal 3"),
  ]);
  await user.click(button("More tabs"));
  await user.click(await screen.findByRole("menuitem", { name: "Terminal 1" }));
  await ready();
  await waitFor(() => expect(document.activeElement).toBe(input()));
  await user.click(button("More tabs"));
  await screen.findByRole("menu");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(button("More tabs")));
});
test("agent marker, title, exit and immediate close", async () => {
  const { terminals, user } = await start();
  await user.click(toggle());
  await ready();
  vi.useFakeTimers();
  vi.setSystemTime(10000);
  act(() =>
    terminals.change("sample-1", {
      startedBy: "agent",
      agentInputAt: Date.now(),
      title: "bad\u202e",
    }),
  );
  expect(tab("Terminal 1, agent, agent typing")).toBeTruthy();
  expect(input().getAttribute("aria-label")).toBe("Terminal 1, bad[U+202E]");
  act(() => {
    vi.advanceTimersByTime(4999);
    terminals.change("sample-1", { title: null });
  });
  expect(tab("Terminal 1, agent, agent typing")).toBeTruthy();
  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(tab("Terminal 1, agent")).toBeTruthy();

  act(() =>
    terminals.change("sample-1", {
      state: "exited",
      agentInputAt: null,
      exit: { code: 0, signal: null },
    }),
  );
  expect(tab("Terminal 1, agent, exited")).toBeTruthy();
  expect(document.querySelector('[data-region="bottom"] [aria-live="polite"]')?.textContent).toBe(
    "Terminal 1 exited with code 0",
  );
  expect(screen.getByText("Process exited with code 0")).toBeTruthy();
  await act(async () => {
    runCommand(commandById("terminal.close"));
  });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("tablist", { name: "Terminals" })).toBeNull();
});

async function serverPane() {
  const source = createMockSource({ projects: [project("p1")], sessions: [session("s1")] });
  const fake = fakeServer(connectedState(1));
  let status: ConnectionStatus = {
    source: "server",
    machine: "Local",
    live: true,
    tooOld: false,
    state: connectedState(1),
  };
  source.getConnection = () => status;
  const listeners = new Set<() => void>();
  source.subscribeConnection = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const app = renderApp({ source, desktop: { server: fake.server } });
  await openSession("s1");
  await app.user.click(toggle());
  expect(screen.getByText("Listing terminals…")).toBeTruthy();
  const t = record();
  const replyLists = (connection: number, terminals: ReturnType<typeof record>[]) =>
    act(async () => {
      for (const method of fake.waiting())
        if (method === "terminals.list") fake.replyTo(method, result({ terminals }, connection));
    });
  const list = async (connection = 1, terminals = [t]) => {
    await replyLists(connection, terminals);
    await waitFor(() => expect(fake.waiting()).toContain("terminals.attach"));
  };
  await list();
  const frame = (bytes: Uint8Array, transfer = 2147483648) =>
    fake.frame({ kind: "data", machine: "local", connection: 1, transfer, bytes });
  const attach = async (text = "abc") => {
    const data = new TextEncoder().encode(text);
    await act(async () => {
      for (const b of data) frame(Uint8Array.of(b));
      fake.replyTo(
        "terminals.attach",
        result({ terminal: t, offset: 10, snapshotBytes: data.length }),
      );
    });
    await ready();
  };
  const change = async (connection: number, machine = "local") =>
    act(async () => {
      status = {
        source: "server",
        live: !!connection,
        machine,
        tooOld: false,
        state: connection
          ? connectedState(connection, "1", [], machine)
          : { state: "connecting", machine, socket: "" },
      };
      for (const listener of listeners) listener();
    });
  const params = (method: string) =>
    fake.requests.filter((r) => r.method === method).map((r) => r.params);
  return { ...app, ...fake, change, attach, frame, list, replyLists, params, listeners };
}

test.each([
  "switch",
  "hide",
  "hide and exit",
  "hide and disconnect",
  "return",
  "exit",
  "remove",
  "disconnect",
])("a pending bracketed paste on %s", async (action) => {
  const f = await serverPane();
  await f.attach("\x1b[?2004h");
  const second = record({ id: "t2", name: "Terminal 2" });
  const changed = (terminal: ReturnType<typeof record>) =>
    act(() =>
      f.emit({
        kind: "event",
        name: "terminals.changed",
        connection: 1,
        data: { terminal },
      }),
    );
  changed(second);
  const text = "x".repeat(100000);
  fireEvent.paste(input(), { clipboardData: { getData: () => text } });
  const paste = "\x1b[200~" + text + "\x1b[201~";
  expect(f.params("terminals.input")).toEqual([{ terminal: "t1", data: paste.slice(0, 65536) }]);
  await f.user.click(tab("Terminal 2"));
  if (action === "return") {
    await act(async () =>
      f.replyTo("terminals.attach", result({ terminal: second, offset: 0, snapshotBytes: 0 })),
    );
    await ready(second.name);
    await f.user.click(tab("Terminal 1"));
    await f.attach("");
    fireEvent.input(input(), { data: "!", inputType: "insertText" });
  }
  if (action === "remove")
    act(() =>
      f.emit({
        kind: "event",
        name: "terminals.removed",
        connection: 1,
        data: { terminal: "t1" },
      }),
    );
  if (action.startsWith("hide")) await f.user.click(toggle());
  const watching = f.listeners.size;
  if (action.endsWith("exit"))
    changed(record({ state: "exited", exit: { code: 0, signal: null } }));
  if (action.endsWith("disconnect")) await f.change(0);
  await act(async () => f.replyTo("terminals.input", result({})));
  expect(f.params("terminals.input")).toEqual(
    action === "switch" || action === "hide" || action === "return"
      ? [{ terminal: "t1", data: paste.slice(65536) + (action === "return" ? "!" : "") }]
      : [],
  );
  if (action === "hide") {
    await act(async () => f.replyTo("terminals.input", result({})));
    expect(f.listeners.size).toBe(watching - 1);
  }
});

test("xterm consumes split UTF-8 and escapes, never opens links or reads the clipboard from output, and pastes once", async () => {
  const f = await serverPane();
  const read = vi.spyOn(navigator.clipboard, "readText").mockResolvedValue("a\r\nb");
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const open = vi.spyOn(window, "open");
  await f.attach("🐋\x1b[?2004h\x1b]52;c;eA==\x07\x1b]8;;https://example.com\x07link\x1b]8;;\x07");
  expect(read).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  expect(f.params("terminals.input")).toEqual([]);
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
  await f.user.click(button("Terminal actions"));
  expect(screen.queryByRole("menuitem", { name: "Select all" })).toBeNull();
  nextFrame();
  const select = await screen.findByRole("menuitem", { name: "Select all" });
  expect(screen.getByRole("menuitem", { name: /Copy/ }).hasAttribute("data-disabled")).toBe(true);
  await f.user.click(select);
  input().focus();
  const key = (key: string) =>
    fireEvent.keyDown(input(), { key, ctrlKey: key !== "Insert", shiftKey: true });
  key("c");
  expect(write).toHaveBeenCalledWith(expect.stringContaining("🐋link"));
  await act(async () => {
    key("v");
  });
  expect(f.params("terminals.input")).toEqual([{ terminal: "t1", data: "\x1b[200~a\rb\x1b[201~" }]);
  await act(async () => f.replyTo("terminals.input", result({})));
  fireEvent.paste(input(), { clipboardData: { getData: () => "native\r\n" } });
  expect(f.params("terminals.input")).toEqual([
    { terminal: "t1", data: "\x1b[200~native\r\x1b[201~" },
  ]);
  await act(async () => f.replyTo("terminals.input", result({})));
  fireEvent.paste(input(), { clipboardData: { getData: () => "é".repeat(524289) } });
  expect(screen.getByText(tooMuchPaste)).toBeTruthy();
  read.mockRejectedValueOnce(Error("denied"));
  await act(async () => {
    key("Insert");
  });
  expect(screen.getByText("Could not access the clipboard.")).toBeTruthy();
  let resolve!: (text: string) => void;
  read.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  key("Insert");
  await f.user.click(toggle());
  await act(async () => resolve("stale"));
  expect(f.params("terminals.input")).toEqual([]);
  expect(f.params("terminals.detach")).toEqual([{ transfer: 2147483648 }]);
});
test("selected lines can be asked about and copied, but not while the button is still down", async () => {
  const f = await serverPane();
  await f.attach("$ pnpm dev\r\nError: port in use\r\n\r\n");
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const bar = () => screen.queryByRole("toolbar", { name: "Selected words" });
  const waits = () => screen.queryByRole("group", { name: "Words from Terminal 1" });
  const selectAll = async () => {
    await f.user.click(button("Terminal actions"));
    await f.user.click(await screen.findByRole("menuitem", { name: "Select all" }));
  };
  expect(bar()).toBeNull();
  await selectAll();
  await waitFor(() => expect(bar()).toBeTruthy());
  expect(waits()).toBeNull();
  fireEvent.pointerDown(input(), { button: 0 });
  await waitFor(() => expect(bar()).toBeNull());
  fireEvent.pointerUp(input(), { button: 0 });
  await waitFor(() => expect(bar()).toBeTruthy());
  await f.user.click(button("Ask about this"));
  expect(waits()?.textContent).toContain("Error: port in use");
  expect(document.activeElement).toBe(screen.getByLabelText("Message"));
  await waitFor(() => expect(bar()).toBeNull());
  await selectAll();
  await waitFor(() => expect(bar()).toBeTruthy());
  await f.user.click(within(bar()!).getByText("Copy"));
  expect(write).toHaveBeenCalledWith("$ pnpm dev\nError: port in use");
  await waitFor(() => expect(bar()).toBeNull());
});
test("disconnect keeps the drawing inert, reconnect lists afresh, and a machine switch abandons a pending attach", async () => {
  const f = await serverPane();
  button("Search").focus();
  await f.attach();
  expect(document.activeElement).toBe(button("Search"));
  const drawn = input();
  await f.change(0);
  expect(input()).toBe(drawn);
  expect(screen.getByText(/Not connected · Connecting/)).toBeTruthy();
  fireEvent.input(input(), { data: "x", inputType: "insertText" });
  expect(f.params("terminals.input")).toEqual([]);
  await f.change(2);
  await f.list(2);
  await f.change(3, "other");
  expect(f.params("terminals.detach")).toEqual([
    { transfer: 2147483648 },
    { transfer: 2147483649 },
  ]);
  await act(async () =>
    f.replyTo("terminals.attach", result({ terminal: record(), offset: 10, snapshotBytes: 0 }, 2)),
  );
  expect(input()).toBeNull();
  await f.replyLists(3, []);
  expect(screen.queryByRole("tablist", { name: "Terminals" })).toBeNull();
  expect(f.params("terminals.create")).toEqual([]);
});
test.each([
  ["stays in the terminal", undefined, () => input()],
  ["stays where the person went meanwhile", "Search", () => button("Search")],
] as const)("after a lost connection the keyboard %s", async (_, moved, place) => {
  const f = await serverPane();
  await f.attach();
  expect(document.activeElement).toBe(input());
  await f.change(0);
  if (moved) button(moved).focus();
  await f.change(2);
  await f.list(2);
  await act(async () =>
    f.replyTo("terminals.attach", result({ terminal: record(), offset: 10, snapshotBytes: 0 }, 2)),
  );
  await ready();
  expect(document.activeElement).toBe(place());
});
test("focus refits and remote size changes do not echo; exit and hiding stop input", async () => {
  const fit = vi
    .spyOn(FitAddon.prototype, "proposeDimensions")
    .mockReturnValue({ cols: 10, rows: 1 });
  const f = await serverPane();
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
  await f.attach();
  expect(f.params("terminals.resize")).toEqual([]);
  nextFrame();
  expect(f.params("terminals.resize")).toEqual([{ terminal: "t1", cols: 20, rows: 5 }]);
  await act(async () =>
    f.emit({
      kind: "event",
      name: "terminals.changed",
      connection: 1,
      data: { terminal: record({ cols: 120, rows: 40 }) },
    }),
  );
  expect(f.params("terminals.resize")).toHaveLength(1);
  await act(async () =>
    f.replyTo("terminals.resize", result({ terminal: record({ cols: 20, rows: 5 }) })),
  );
  fit.mockReturnValue({ cols: 412, rows: 204 });
  input().blur();
  input().focus();
  input().blur();
  input().focus();
  expect(f.params("terminals.resize")).toEqual([]);
  nextFrame();
  expect(f.params("terminals.resize")).toEqual([{ terminal: "t1", cols: 400, rows: 200 }]);
  await act(async () =>
    f.replyTo("terminals.resize", { outcome: "error", code: "internal", message: "Cannot resize" }),
  );
  expect(screen.getByText("Cannot resize")).toBeTruthy();
  for (const key of ["c", "k", "b", "n", "p"])
    fireEvent.keyDown(input(), { key, ctrlKey: true, keyCode: key.toUpperCase().charCodeAt(0) });
  fireEvent.keyDown(input(), { key: "Escape", keyCode: 27 });
  expect(f.params("terminals.input")).toEqual([{ terminal: "t1", data: "\x03" }]);
  await act(async () => f.replyTo("terminals.input", result({})));
  expect(f.params("terminals.input")).toEqual([{ terminal: "t1", data: "\x0b\x02\x0e\x10\x1b" }]);
  await act(async () =>
    f.emit({
      kind: "event",
      name: "terminals.changed",
      connection: 1,
      data: { terminal: record({ state: "exited", exit: { code: null, signal: "SIGHUP" } }) },
    }),
  );
  expect(screen.getByText("Process exited with signal SIGHUP")).toBeTruthy();
  await act(async () => f.replyTo("terminals.input", result({})));
  fireEvent.input(input(), { data: "ignored", inputType: "insertText" });
  expect(f.params("terminals.input")).toEqual([]);
});

test("live output can request device status, cursor position and attributes without reading back content", async () => {
  restoreRealTimers();
  const f = await serverPane();
  const { Terminal } = await import("@xterm/xterm");
  const opened = vi.spyOn(Terminal.prototype, "open");
  vi.spyOn(HTMLSpanElement.prototype, "offsetWidth", "get").mockReturnValue(320);
  vi.spyOn(HTMLSpanElement.prototype, "offsetHeight", "get").mockReturnValue(18);
  vi.spyOn(FitAddon.prototype, "proposeDimensions").mockReturnValue(undefined);
  await f.attach("");
  button("Search").focus();
  const read = vi.spyOn(navigator.clipboard, "readText").mockResolvedValue("ignored");
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const terminal = opened.mock.contexts[0] as InstanceType<typeof Terminal>;
  const title = vi.fn();
  terminal.onTitleChange(title);
  const pageTitle = document.title;
  const content = [
    "\x1b]0;sample title\x07\x1b[20t\x1b[21t",
    "\x1b]52;c;eA==\x07\x1b]52;c;?\x07",
    "\x1b]4;1;#123456\x07\x1b]4;1;?\x07",
    ...[10, 11, 12].map((n) => "\x1b]" + n + ";#123456\x07\x1b]" + n + ";?\x07"),
    "\x1b]50;monospace\x07\x1b]50;?\x07\x05",
    "\x1bP$qm\x1b\\\x1bP$qtext\x1b\\\x1b[4$p\x1b[?1234$p",
    "\x1b]8;;https://example.com/\x07link\x1b]8;;\x07",
    "\x1b[5n\x1b[6n\x1b[?6n\x1b[c\x1b[>c",
  ].join("");
  const parsed = new Promise<void>((done) => terminal.onWriteParsed(() => done()));
  f.frame(Uint8Array.from(new TextEncoder().encode(content)));
  await parsed;
  expect(title).toHaveBeenCalledWith("sample title");
  expect(document.title).toBe(pageTitle);
  expect(read).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
  const element = terminal.element!.querySelector<HTMLElement>(".xterm-screen")!;
  element.style.padding = "0px";
  const activate = vi.spyOn(terminal.options.linkHandler!, "activate");
  const point = { clientX: 5, clientY: 5 };
  fireEvent.mouseMove(element, point);
  fireEvent.mouseDown(element, point);
  fireEvent.mouseUp(element, point);
  expect(activate).toHaveBeenCalledOnce();
  expect(open).not.toHaveBeenCalled();
  fireEvent.mouseDown(element, { ...point, ctrlKey: true });
  fireEvent.mouseUp(element, { ...point, ctrlKey: true });
  expect(open).toHaveBeenCalledWith("https://example.com/", "_blank", "noopener,noreferrer");
  expect(confirm).not.toHaveBeenCalled();
  expect(f.params("terminals.input")).toEqual([{ terminal: "t1", data: "\x1b[0n" }]);
  await act(async () => f.replyTo("terminals.input", result({})));
  expect(f.params("terminals.input")).toEqual([
    { terminal: "t1", data: "\x1b[1;5R\x1b[?1;5R\x1b[?1;2c\x1b[>0;276;0c" },
  ]);
  await act(async () => f.replyTo("terminals.input", result({})));
  expect(f.params("terminals.input")).toEqual([]);
});

test("a terminal start failure checks the session folder before offering the picker", async () => {
  const { user, terminals, source } = await start();
  await user.click(toggle());
  await ready();
  const check = vi.spyOn(source, "projectMissing").mockResolvedValue(ok(true));
  terminals.fail("create", { message: "Gone", code: "not_found" });
  await user.click(button("New terminal"));
  expect(check).toHaveBeenCalledWith("p1");
  await user.click(button("Choose another place"));
  vi.spyOn(source, "relocateProject").mockResolvedValue(
    ok({ warning: "", confirm: "", missing: [{ folder: "/lost" }] }),
  );
  await user.click(await screen.findByRole("button", { name: "Use this folder" }));
  await ready("Terminal 2");
  expect(screen.getByText("Worktrees not found: /lost")).toBeTruthy();
});

test.each([
  { machine: "000000000001", session: "s01", port: 42001 },
  { machine: "000000000001", session: "s01", port: 42001, host: "127.0.0.1" },
  { machine: "000000000001", session: "s01", port: 42001, host: "localhost" },
  { machine: "local", session: "s07", port: 5173 },
  { machine: "000000000001", session: "s01", port: null, managed: false },
  { machine: "000000000001", session: "s01", port: null, managed: true },
])(
  "the terminal shows the OSC address and loads it in the session on $machine",
  async ({ machine, session, port, managed, host = "[::1]" }) => {
    const { Terminal } = await import("@xterm/xterm");
    const opened = vi.spyOn(Terminal.prototype, "open");
    const { createWorkspace, showView } = await import("../test/app");
    const { readBrowser } = await import("../browser");
    const workspace = createWorkspace({});
    const target = { machine, route: 1, session };
    const request = vi.fn(async ({ action }: { action: string }) => {
      if (action === "create") return 7;
      if (action !== "list") return action === "load";
      return {
        ...target,
        revision: 1,
        name: "Studio",
        windows: false,
        connection: 1,
        reason: null,
        limit: null,
        rows: [{ id: 7, local: 42001, remote: 5173, state: "open", reason: null, generation: 1 }],
      };
    });
    const browser = readBrowser({ request, onChange: () => {}, onView: () => {} });
    const { user } = renderApp({
      workspace,
      desktop: { browser, platform: port === null && !managed ? "windows" : "linux" },
    });
    await waitFor(() => expect(workspace.source.getState()?.sessions.length).toBeGreaterThan(0));
    if (managed) {
      const { readState } = await import("../desktop");
      const status = workspace.source.forMachine!(machine).getConnection();
      if (status.source !== "server") throw Error("Missing connection");
      Object.assign(status.state, readState({ ...status.state, forwardByServer: true }));
    }
    act(() => showView({ kind: "session", id: target.machine + "/" + target.session }));
    await user.click(toggle());
    await ready();
    const terminal = opened.mock.contexts.at(-1) as InstanceType<typeof Terminal>;
    const handler = terminal.options.linkHandler!;
    const range = { start: { x: 1, y: 1 }, end: { x: 4, y: 1 } };
    const url = `http://${host}:5173/test?p=1#top`;
    const event = new MouseEvent("mouseup", { ctrlKey: true });
    act(() => handler.hover!(event, url, range));
    expect(screen.getByRole("tooltip").textContent).toContain(url);
    if (port === null) {
      expect(screen.getByRole("tooltip").textContent).not.toContain("click to open");
      act(() => handler.activate(event, url, range));
      expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ action: "create" }));
      expect(screen.queryByRole("tab", { name: "Browser", selected: true })).toBeNull();
      return;
    }
    expect(screen.getByRole("tooltip").textContent).toContain("Ctrl+click to open");
    act(() => handler.leave!(event, url, range));
    expect(screen.queryByRole("tooltip")).toBeNull();
    act(() => handler.activate(event, url, range));
    await screen.findByRole("tab", { name: "Browser", selected: true });
    if (machine === "local")
      expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ action: "create" }));
    else
      expect(request).toHaveBeenCalledWith({
        ...target,
        connection: 1,
        action: "create",
        remote: 5173,
        ...(host !== "localhost" && { family: host === "[::1]" ? 6 : 4 }),
      });
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith({
        ...target,
        connection: 1,
        action: "load",
        text: machine === "local" ? url : `http://127.0.0.1:${port}/test?p=1#top`,
      }),
    );
  },
);

test("a late command exit removes the offer to run it again", async () => {
  const command = { name: "Build", line: "make" };
  const { user, port, terminals } = await start([command]);
  const size = { cols: 80, rows: 24 };
  const exited = { state: "exited" as const, exit: { code: 0, signal: null } };
  await port.create(size, command);
  terminals.change("sample-1", exited);
  terminals.fail("create", { code: "terminals_unavailable", message: "Timed out" });
  await user.click(button("Terminal commands"));
  await user.click(await screen.findByRole("menuitem", { name: /Build/ }));
  await screen.findByRole("button", { name: "Try again" });
  await act(async () => {
    await port.create(size, command);
    terminals.change("sample-2", exited);
  });
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(screen.queryByText(/Timed out/)).toBeNull();
});

test("an open terminal follows the code font and the matching font of a preset", async ({
  onTestFinished,
}) => {
  const sheet = document.createElement("style");
  sheet.textContent = tokens + ".font-code { font-family: var(--font-mono) }";
  document.head.append(sheet);
  onTestFinished(() => sheet.remove());
  const { Terminal } = await import("@xterm/xterm");
  const opened = vi.spyOn(Terminal.prototype, "open");
  const { user } = await start();
  await user.click(toggle());
  await ready();
  const terminal = opened.mock.contexts[0] as InstanceType<typeof Terminal>;
  expect(terminal.options.fontFamily).toContain("Geist Mono Variable");
  act(() => writeSavedSetting("font", "inter"));
  expect(terminal.options.fontFamily).toContain("JetBrains Mono Variable");
  act(() => writeSavedSetting("codeFont", "geist-mono"));
  expect(terminal.options.fontFamily).toContain("Geist Mono Variable");
  act(() => writeSavedSetting("codeFont", "system"));
  expect(terminal.options.fontFamily).toBe("ui-monospace, monospace");
});

test("an open terminal follows both schemes and uses built-in contrast", async () => {
  const { Terminal } = await import("@xterm/xterm");
  const opened = vi.spyOn(Terminal.prototype, "open");
  const { user } = await start();
  await user.click(toggle());
  await ready();
  const terminal = opened.mock.contexts[0] as InstanceType<typeof Terminal>;
  const light = terminal.options.theme!;
  expect(light.green).toMatch(/^#[\da-f]{6}$/i);
  expect(light.brightYellow).toBeDefined();
  act(() => writeSavedSetting("theme.light", "Paper"));
  const paper = terminal.options.theme!.green;
  expect(paper).not.toBe(light.green);
  act(() => writeSavedSetting("theme", "dark"));
  expect(terminal.options.theme!.green).not.toBe(paper);
  expect(terminal.options.theme!.extendedAnsi).toBeUndefined();
  expect(terminal.options.minimumContrastRatio).toBe(4.5);
});

test("a pending attachment opens with the latest theme", async () => {
  const { Terminal } = await import("@xterm/xterm");
  const opened = vi.spyOn(Terminal.prototype, "open");
  const f = await serverPane();
  act(() => writeSavedSetting("theme", "dark"));
  await f.attach("");
  const terminal = opened.mock.contexts[0] as InstanceType<typeof Terminal>;
  expect(terminal.options.theme!.green).toBe("#5ccb83");
});

test("an explicit page request selects the personal Browser and forwards the whole address once", async () => {
  const { createWorkspace, showView } = await import("../test/app");
  const { readBrowser } = await import("../browser");
  const workspace = createWorkspace({});
  const target = { machine: "000000000001", route: 1, session: "s01" };
  let available: boolean | "limit_reached" = true;
  const request = vi.fn(async ({ action }: { action: string }) => {
    if (action === "create") return 7;
    if (action !== "list") return action === "loadPersonal" && available;
    return {
      ...target,
      revision: 1,
      name: "Studio",
      windows: false,
      connection: 1,
      reason: null,
      limit: null,
      rows: [{ id: 7, local: 42001, remote: 4321, state: "open", reason: null, generation: 1 }],
    };
  });
  const browser = readBrowser({ request, onChange: () => {}, onView: () => {} });
  const mock = createMockTerminalSource(workspace.source, [
    record({ target: { session: target.session } }),
  ]);
  let open: ((url: string) => void) | undefined;
  const { user } = renderApp({ workspace, desktop: { browser, platform: "linux" } });
  await waitFor(() => expect(workspace.source.getState()?.sessions.length).toBeGreaterThan(0));
  workspace.tools.get(target.machine)!.terminals = (...args) => {
    const port = mock(...args);
    return {
      ...port,
      attach(id, receive, page) {
        open = page;
        return port.attach(id, receive);
      },
    };
  };
  act(() => showView({ kind: "session", id: target.machine + "/" + target.session }));
  await user.click(toggle());
  await ready();
  act(() => open!("http://localhost:4321/sign-in?from=terminal#continue"));
  await screen.findByRole("tab", { name: "Browser", selected: true });
  expect(request).toHaveBeenCalledWith({
    ...target,
    action: "create",
    connection: 1,
    remote: 4321,
  });
  expect(request.mock.calls.filter(([value]) => value.action === "loadPersonal")).toEqual([
    [
      {
        ...target,
        action: "loadPersonal",
        connection: 1,
        text: "http://127.0.0.1:42001/sign-in?from=terminal#continue",
      },
    ],
  ]);
  expect(input()).toBeTruthy();
  available = false;
  const blocked = "http://localhost:4321/blocked";
  act(() => open!(blocked));
  await screen.findByText(/Could not open a personal page/);
  const notice = within(screen.getByText(blocked).closest<HTMLElement>('[role="status"]')!);
  expect(notice.queryByText("Open in browser")).toBeNull();
  await user.click(notice.getByRole("button", { name: "Copy address" }));
  expect(await navigator.clipboard.readText()).toBe(blocked);
  available = "limit_reached";
  const fifth = "http://localhost:4321/fifth";
  act(() => open!(fifth));
  await screen.findByText("Four Browser pages are already open. Close one and try again.");
  await user.click(screen.getByRole("button", { name: "Copy address" }));
  expect(await navigator.clipboard.readText()).toBe(fifth);
});

test("terminal output does not navigate and an external request waits for consent", async () => {
  const f = await serverPane();
  const url = "https://example.org/login?k=1";
  const outside = vi.spyOn(window, "open").mockReturnValue(null);
  await f.attach(url + "\r\n\x1b]0;" + url + "\x07");
  expect(screen.queryByText("Open in browser")).toBeNull();
  const send = (address: string) =>
    f.emit({
      kind: "event",
      connection: 1,
      name: "terminals.openPage",
      data: { terminal: "t1", transfer: 2147483648, url: address },
    });
  act(() => send("http://localhost:4321"));
  screen.getByText("This device cannot open the session’s page.");
  screen.getByText("http://localhost:4321");
  button("Copy address");
  expect(screen.queryByText("Open in browser")).toBeNull();
  act(() => send("http://127.0.0.2:4321"));
  screen.getByText("http://127.0.0.2:4321");
  expect(screen.queryByText("Open in browser")).toBeNull();
  act(() => send(url));
  within(button("Open in browser").closest<HTMLElement>('[role="status"]')!).getByText(url);
  expect(outside).not.toHaveBeenCalled();
  await f.user.click(button("Open in browser"));
  expect(outside).toHaveBeenCalledWith(url, "_blank", "noopener,noreferrer");
  await f.user.click(button("Dismiss"));
  await f.change(0);
  act(() => send(url));
  expect(screen.queryByText("Open in browser")).toBeNull();
});
