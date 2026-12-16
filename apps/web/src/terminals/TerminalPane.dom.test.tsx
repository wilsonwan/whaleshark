import { FitAddon } from "@xterm/addon-fit";
import { connectedState, fakeServer, result } from "../test/server";
import type { ConnectionStatus } from "../sessions/data";
import { record } from "./test-data";
import { tooMuchPaste } from "./input";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { createMockSource } from "../sessions/mock";
import { openSession } from "../test/git";
import { renderApp } from "../test/app";
import { project, session } from "../test/sessions";
import { createMockTerminalSource } from "./mock-source";
import { getLayout, layoutStorageKey } from "../layout/layout";
import { commandById, runCommand } from "../commands/registry";
import { getOverlays } from "../shell/overlays";
import { setAsksFirst } from "../settings/confirmations";

beforeEach(() => {
  Object.defineProperty(Element.prototype, "getAnimations", {
    configurable: true,
    value: () => [],
  });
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
  Reflect.deleteProperty(Element.prototype, "getAnimations");
  vi.useRealTimers();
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
async function start() {
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("s1"), session("s2"), session("s3", { archivedAt: 1 })],
  });
  const terminals = createMockTerminalSource(source);
  const app = renderApp({ source, terminals });
  await openSession("s1");
  return { ...app, terminals, port: terminals("local", 0, "s1") };
}
test("explicit open starts once, attaches, keeps shell keys, confirms close and restores focus", async () => {
  const { user } = await start();
  await user.click(toggle());
  await ready();
  expect(document.activeElement).toBe(input());
  expect(screen.getByRole("tablist", { name: "Terminals" })).toBeTruthy();
  expect(tab("Terminal 1").getAttribute("aria-selected")).toBe("true");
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
  fireEvent.keyDown(input(), { key: "`", ctrlKey: true });
  expect(document.activeElement).toBe(toggle());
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
});
test("hidden New, cycling, session switches, selection and Files are independent", async () => {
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
  await openSession("s3");
  expect(commandById("terminal.new").available()).toBe(false);
});
test("restoring a pane, list and create errors, retry, attach failure and loss", async () => {
  localStorage.setItem(layoutStorageKey, JSON.stringify({ bottom: true }));
  const { terminals, user } = await start();
  await waitFor(() => expect(screen.queryByRole("tablist", { name: "Terminals" })).toBeNull());
  terminals.fail("create", { message: "No more shells", code: "too_many_terminals" });
  await user.click(button("New terminal"));
  expect(screen.getByText("No more shells")).toBeTruthy();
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
  const resync = (snapshotBytes = 0) =>
    fake.emit({
      kind: "event",
      connection: 1,
      name: "terminals.resync",
      data: { transfer: 2147483648, offset: 95, snapshotBytes },
    });
  const changed = (terminal: ReturnType<typeof record>) =>
    fake.emit({ kind: "event", connection: 1, name: "terminals.changed", data: { terminal } });
  return { ...app, ...fake, change, attach, frame, list, replyLists, params, resync, changed };
}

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

test("resync replaces the emulator and a gap requires a fresh attach", async () => {
  const f = await serverPane();
  await f.attach();
  const first = input();
  const transfer = 2147483648;
  act(() =>
    f.emit({
      kind: "event",
      connection: 1,
      name: "terminals.resync",
      data: { transfer, offset: 95, snapshotBytes: 2 },
    }),
  );
  expect(input()).not.toBe(first);
  expect(screen.getByText("Attaching…")).toBeTruthy();
  fireEvent.input(input(), { data: "disabled", inputType: "insertText" });
  act(() => f.frame(Uint8Array.of(65, 66)));
  await ready();
  expect(f.params("terminals.input")).toEqual([]);
  expect(screen.getAllByRole("tab")).toHaveLength(1);
  act(() => f.frame(new Uint8Array(65537)));
  expect(input()).toBeNull();
  expect(f.params("terminals.detach")).toEqual([{ transfer }]);
  await act(async () =>
    f.replyTo("terminals.detach", {
      outcome: "error",
      code: "internal",
      message: "Could not detach",
    }),
  );
  expect(screen.getByText("Could not detach")).toBeTruthy();
  await f.user.click(button("Try again"));
  expect(f.params("terminals.attach")).toEqual([{ transfer: transfer + 1, terminal: "t1" }]);
  await act(async () => {
    f.frame(new Uint8Array(65537));
    f.replyTo("terminals.attach", result({ terminal: record(), offset: 101, snapshotBytes: 0 }));
  });
  await ready();
  fireEvent.input(input(), { data: "x", inputType: "insertText" });
  await act(async () =>
    f.replyTo("terminals.input", {
      outcome: "error",
      code: "terminal_exited",
      message: "Already exited",
    }),
  );
  expect(screen.getByText("Already exited")).toBeTruthy();
  expect(f.params("terminals.list")).toHaveLength(1);
});

test("the palette starts a terminal and the remaining app shortcuts work from its input", async () => {
  const { user } = await start();
  await user.click(button("Search"));
  const palette = await screen.findByRole("combobox", { name: "Search commands and sessions" });
  await user.type(palette, "New terminal");
  await user.keyboard("{Enter}");
  await ready();
  await waitFor(() => expect(document.activeElement).toBe(input()));
  fireEvent.keyDown(input(), { key: "b", ctrlKey: true, altKey: true });
  expect(getLayout().state.tools).toBe(true);
  fireEvent.keyDown(input(), { key: "f", ctrlKey: true, shiftKey: true });
  expect(screen.getByRole("searchbox", { name: "Search in files" })).toBeTruthy();
  fireEvent.keyDown(input(), { key: "g", ctrlKey: true, shiftKey: true });
  expect(tab("Git").getAttribute("aria-selected")).toBe("true");
  fireEvent.keyDown(input(), { key: ",", ctrlKey: true });
  expect(getOverlays().settings).toBe("general");
});

function paste(text: string) {
  fireEvent.paste(input(), { clipboardData: { getData: () => text } });
}

test("a resync keeps accepted input in order and rejects a paste read for the old screen", async () => {
  const f = await serverPane();
  await f.attach("");
  let resolve!: (text: string) => void;
  const read = vi.spyOn(navigator.clipboard, "readText").mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  fireEvent.keyDown(input(), { key: "Insert", shiftKey: true });
  expect(read).toHaveBeenCalledOnce();
  paste("first");
  paste("second");
  act(() => f.resync());
  await act(async () => resolve("late"));
  expect(f.params("terminals.input")).toEqual([{ terminal: "t1", data: "first" }]);
  await act(async () => f.replyTo("terminals.input", result({})));
  paste("third");
  expect(f.params("terminals.input")).toEqual([{ terminal: "t1", data: "second" }]);
  await act(async () => f.replyTo("terminals.input", result({})));
  expect(f.params("terminals.input")).toEqual([{ terminal: "t1", data: "third" }]);
});

test("a resync preserves the end of a bracketed paste even during a replacement snapshot", async () => {
  const f = await serverPane();
  await f.attach("\x1b[?2004h");
  paste("a".repeat(65536));
  expect(f.params("terminals.input")).toEqual([
    { terminal: "t1", data: "\x1b[200~" + "a".repeat(65530) },
  ]);
  act(() => f.resync(1));
  await act(async () => f.replyTo("terminals.input", result({})));
  expect(f.params("terminals.input")).toEqual([{ terminal: "t1", data: "aaaaaa\x1b[201~" }]);
  act(() => f.frame(Uint8Array.of(65)));
  await ready();
});

test("an input failure after a redraw still reports the error and clears queued input", async () => {
  const f = await serverPane();
  await f.attach("");
  paste("first");
  paste("second");
  act(() => f.resync());
  await act(async () =>
    f.replyTo("terminals.input", { outcome: "error", code: "internal", message: "Input failed" }),
  );
  expect(screen.getByText("Input failed")).toBeTruthy();
  expect(f.params("terminals.input")).toEqual([]);
});

test("a same-batch change supplies the size before the first replacement byte is drawn", async () => {
  const f = await serverPane();
  const { Terminal } = await import("@xterm/xterm");
  const write = vi.spyOn(Terminal.prototype, "write");
  const dispose = vi.spyOn(Terminal.prototype, "dispose");
  await f.attach("");
  act(() => {
    f.changed(record({ cols: 121, rows: 42 }));
    f.resync(1);
    f.frame(Uint8Array.of(65));
    const drawing = write.mock.contexts[0] as InstanceType<typeof Terminal>;
    expect([drawing.cols, drawing.rows]).toEqual([121, 42]);
  });
  await ready();
  expect(dispose).toHaveBeenCalledOnce();
  await f.user.click(toggle());
  expect(dispose).toHaveBeenCalledTimes(2);
});

test.each([record({ id: "t2" }), record({ target: { session: "s2" } }), record({ createdAt: 2 })])(
  "rejects an attach for a different terminal %o",
  async (terminal) => {
    const f = await serverPane();
    await act(async () =>
      f.replyTo("terminals.attach", result({ terminal, offset: 0, snapshotBytes: 0 })),
    );
    expect(screen.getByText("The server returned a different terminal.")).toBeTruthy();
    expect(input()).toBeNull();
    expect(f.params("terminals.detach")).toHaveLength(1);
  },
);

test("a delayed detach failure and unsent input stay with the previous tab", async () => {
  const f = await serverPane();
  await f.attach("");
  paste("first");
  paste("second");
  const other = record({ id: "t2", name: "Terminal 2" });
  act(() => f.changed(other));
  await f.user.click(tab("Terminal 2"));
  await act(async () =>
    f.replyTo("terminals.attach", result({ terminal: other, offset: 0, snapshotBytes: 0 })),
  );
  await ready("Terminal 2");
  await act(async () => {
    f.replyTo("terminals.input", result({}));
    f.replyTo("terminals.detach", {
      outcome: "error",
      code: "not_found",
      message: "Previous terminal closed",
    });
  });
  expect(f.params("terminals.input")).toEqual([]);
  expect(screen.queryByText("Previous terminal closed")).toBeNull();
  expect(f.params("terminals.list")).toEqual([]);
});

test("machines with the same session and tab ids remember independent selections", async () => {
  const f = await serverPane();
  await f.attach("");
  const other = record({ id: "t2", name: "Terminal 2" });
  act(() => f.changed(other));
  await f.user.click(tab("Terminal 2"));
  await act(async () =>
    f.replyTo("terminals.attach", result({ terminal: other, offset: 0, snapshotBytes: 0 })),
  );
  await ready("Terminal 2");
  await f.change(2, "other");
  await f.list(2, [record(), other]);
  expect(f.params("terminals.attach")).toMatchObject([{ terminal: "t1" }]);
  await act(async () =>
    f.replyTo("terminals.attach", result({ terminal: record(), offset: 0, snapshotBytes: 0 }, 2)),
  );
  await ready();
  await f.change(3);
  await f.list(3, [record(), other]);
  expect(f.params("terminals.attach")).toMatchObject([{ terminal: "t2" }]);
});

test("live output can request device status, cursor position and attributes without reading back content", async () => {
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
  expect(confirm).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  expect(f.params("terminals.input")).toEqual([{ terminal: "t1", data: "\x1b[0n" }]);
  await act(async () => f.replyTo("terminals.input", result({})));
  expect(f.params("terminals.input")).toEqual([
    { terminal: "t1", data: "\x1b[1;5R\x1b[?1;5R\x1b[?1;2c\x1b[>0;276;0c" },
  ]);
  await act(async () => f.replyTo("terminals.input", result({})));
  expect(f.params("terminals.input")).toEqual([]);
});

test("the live screen retains exactly 1000 rows above the viewport", async () => {
  const f = await serverPane();
  const { Terminal } = await import("@xterm/xterm");
  const opened = vi.spyOn(Terminal.prototype, "open");
  await f.attach("");
  const terminal = opened.mock.contexts[0] as InstanceType<typeof Terminal>;
  const lines = Array.from({ length: 1024 }, (_, i) => String(i)).join("\r\n");
  for (const text of [lines, "\r\n1024"]) {
    const parsed = new Promise<void>((done) => terminal.onWriteParsed(() => done()));
    f.frame(Uint8Array.from(new TextEncoder().encode(text)));
    await parsed;
    expect(terminal.buffer.active.length).toBe(1024);
    expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe(
      text === lines ? "0" : "1",
    );
  }
});

test("resize samples one size per frame, follows remote changes and sends only the last pending size", async () => {
  const f = await serverPane();
  const { Terminal } = await import("@xterm/xterm");
  const opened = vi.spyOn(Terminal.prototype, "open");
  const fit = vi
    .spyOn(FitAddon.prototype, "proposeDimensions")
    .mockReturnValue({ cols: 80, rows: 24 });
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
  const request = vi.spyOn(window, "requestAnimationFrame");
  const cancel = vi.spyOn(window, "cancelAnimationFrame");
  await f.attach("");
  const terminal = opened.mock.contexts[0] as InstanceType<typeof Terminal>;
  const focus = () => {
    input().blur();
    input().focus();
  };
  focus();
  focus();
  expect(f.params("terminals.resize")).toEqual([]);
  nextFrame();
  expect(fit).toHaveBeenCalledOnce();
  expect(f.params("terminals.resize")).toEqual([{ terminal: "t1", cols: 80, rows: 24 }]);
  act(() => f.changed(record({ cols: 120, rows: 40 })));
  expect([terminal.cols, terminal.rows]).toEqual([120, 40]);
  nextFrame();
  expect(fit).toHaveBeenCalledOnce();
  for (const cols of [90, 91, 92]) {
    fit.mockReturnValue({ cols, rows: 25 });
    focus();
    nextFrame();
    expect(f.params("terminals.resize")).toHaveLength(1);
  }
  await act(async () => f.replyTo("terminals.resize", result({ terminal: record() })));
  nextFrame();
  expect(f.params("terminals.resize")).toEqual([{ terminal: "t1", cols: 92, rows: 25 }]);
  await act(async () =>
    f.replyTo("terminals.resize", result({ terminal: record({ cols: 92, rows: 25 }) })),
  );
  nextFrame();
  expect(f.params("terminals.resize")).toEqual([]);
  request.mockClear();
  focus();
  const scheduled = request.mock.results.map((r) => r.value);
  expect(scheduled.length).toBeGreaterThan(0);
  cancel.mockClear();
  fireEvent.click(toggle());
  for (const id of scheduled) expect(cancel).toHaveBeenCalledWith(id);
  nextFrame();
  expect(f.params("terminals.resize")).toEqual([]);
});

test("a replacement with the same id detaches the previous screen and abandons its queue", async () => {
  const f = await serverPane();
  await f.attach("");
  paste("first");
  paste("second");
  act(() => f.changed(record({ createdAt: 2 })));
  expect(f.params("terminals.detach")).toEqual([{ transfer: 2147483648 }]);
  expect(f.params("terminals.attach")).toEqual([{ terminal: "t1", transfer: 2147483649 }]);
  await act(async () => f.replyTo("terminals.input", result({})));
  expect(f.params("terminals.input")).toEqual([]);
});

test("restoring focus after a resync does not echo a different client's size", async () => {
  const f = await serverPane();
  vi.spyOn(FitAddon.prototype, "proposeDimensions").mockReturnValue({ cols: 80, rows: 24 });
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
  await f.attach("");
  expect(document.activeElement).toBe(input());
  nextFrame();
  await act(async () => f.replyTo("terminals.resize", result({ terminal: record() })));
  act(() => {
    f.changed(record({ cols: 121, rows: 42 }));
    f.resync();
  });
  expect(document.activeElement).toBe(input());
  nextFrame();
  expect(f.params("terminals.resize")).toEqual([]);
});
test.each([
  ["removed", "This session's worktree was removed."],
  ["missing", "This session's worktree is gone."],
] as const)(
  "a session whose worktree is %s offers no terminal and says why",
  async (state, text) => {
    const source = createMockSource({
      projects: [project("p1")],
      sessions: [session("s1", { worktree: { branch: "work", state } })],
    });
    const terminals = createMockTerminalSource(source);
    const { user } = renderApp({ source, terminals });
    await openSession("s1");
    await user.click(toggle());
    const pane = screen.getByRole("region", { name: "Bottom pane" });
    expect(within(pane).queryByRole("button", { name: "New terminal" })).toBeNull();
    expect(within(pane).getByText(text)).toBeTruthy();
  },
);

test("a running terminal closes without asking when asking first is turned off", async () => {
  setAsksFirst("closeTerminal", false);
  const { user } = await start();
  await user.click(toggle());
  await ready();
  await user.click(button("Close Terminal 1"));
  expect(screen.queryByRole("dialog", { name: "Close Terminal 1?" })).toBeNull();
  await waitFor(() => expect(screen.queryByRole("tablist", { name: "Terminals" })).toBeNull());
});
