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
  expect(await screen.findByText("No terminals")).toBeTruthy();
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
  expect(await screen.findByText("No terminals")).toBeTruthy();
  await openSession("s1");
  await ready("Terminal 2");
  expect(tab("Files").getAttribute("aria-selected")).toBe("true");
  await openSession("s3");
  expect(commandById("terminal.new").available()).toBe(false);
});
test("restoring a pane, list and create errors, retry, attach failure and loss", async () => {
  localStorage.setItem(layoutStorageKey, JSON.stringify({ bottom: true }));
  const { terminals, user } = await start();
  expect(await screen.findByText("No terminals")).toBeTruthy();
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
  expect(screen.getByText("No terminals")).toBeTruthy();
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
  const list = async (connection = 1) => {
    await act(async () => fake.replyTo("terminals.list", result({ terminals: [t] }, connection)));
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
  return { ...app, ...fake, change, attach, frame, list, params };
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
  await f.user.click(button("Terminal actions"));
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
  await act(async () => f.replyTo("terminals.list", result({ terminals: [] }, 3)));
  expect(screen.getByText("No terminals")).toBeTruthy();
  expect(f.params("terminals.create")).toEqual([]);
});
test("focus refits and remote size changes do not echo; exit and hiding stop input", async () => {
  const fit = vi
    .spyOn(FitAddon.prototype, "proposeDimensions")
    .mockReturnValue({ cols: 10, rows: 1 });
  const f = await serverPane();
  await f.attach();
  await waitFor(() =>
    expect(f.params("terminals.resize")).toEqual([{ terminal: "t1", cols: 20, rows: 5 }]),
  );
  await act(async () =>
    f.emit({
      kind: "event",
      name: "terminals.changed",
      connection: 1,
      data: { terminal: record({ cols: 120, rows: 40 }) },
    }),
  );
  fit.mockReturnValue({ cols: 412, rows: 204 });
  input().blur();
  input().focus();
  input().blur();
  input().focus();
  await waitFor(() =>
    expect(f.params("terminals.resize")).toEqual([
      { terminal: "t1", cols: 20, rows: 5 },
      { terminal: "t1", cols: 400, rows: 200 },
    ]),
  );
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
