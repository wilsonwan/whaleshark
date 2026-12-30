import { missionsFeature, type SessionPort, type Terminal } from "@whaleshark/protocol";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { readDesktop, type DesktopServer, type RequestOutcome } from "../desktop";
import { currentView, getHistory, goBack, showView } from "../history";
import { getLayout, updateLayout } from "../layout";
import { showToolsTab } from "../shell";
import { createWorkspace, renderApp } from "../test/app";
import { machinesConnected } from "../test/connections";
import { useFastClock } from "../test/fast-clock";
import { fakeMachines, forgeId, localSummary, sshState, sshSummary } from "../test/machines";
import { friends, missionId } from "../test/missions";
import { agent, connectedState, fakeServer, machine, result, sessionEntity } from "../test/server";
import { deferred } from "../test/agents";
import { terminalRecord } from "../test/terminals";
import { restoreRealTimers } from "../test/timers";
import type { View } from "./desktop";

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

const pages = ["folder-commands", "command-pages", "session-ports", "portForwardStreams"];
const servers = [...pages, "session-servers"];
const dev = { name: "Dev", line: "make dev" };
const docs = { name: "Docs", line: "make docs" };
const check = { name: "Check", line: "make check" };
const commands = [
  { ...dev, page: "http://localhost:5173/admin" },
  { ...docs, page: "http://127.0.0.1:4000/" },
  check,
];

/** The terminals and ports of one computer, which answers at once. */
function computer(id: string, features: string[]) {
  const fake = fakeServer(connectedState(1, "1", features, id));
  let connection = 1;
  let terminals: Terminal[] = [];
  let ports: SessionPort[] = [];
  let made = 0;
  let refusal: string | undefined;
  const looks = vi.fn();
  let lookupProblem: string | undefined;
  const held: Promise<void>[] = [];
  const changed = (terminal: Terminal) => {
    terminals = [...terminals.filter((t) => t.id !== terminal.id), terminal];
    fake.emit({ kind: "event", connection, name: "terminals.changed", data: { terminal } });
  };
  async function answer(method: string, params: Record<string, unknown>) {
    const target = params.target as { session: string };
    switch (method) {
      case "terminals.list":
        return {
          terminals: terminals.filter((t) => !target || t.target.session === target.session),
        };
      case "terminals.create": {
        if (refusal) return refusal;
        const command = params.command as typeof dev;
        expect(Object.keys(command)).toEqual(["name", "line"]);
        const running = terminals.find(
          (t) =>
            t.state === "running" &&
            t.command?.line === command.line &&
            t.target.session === target.session,
        );
        if (running) return { terminal: running };
        const terminal: Terminal = {
          id: "t" + ++made,
          target,
          name: command.name,
          command,
          title: null,
          folder: "/code/shop",
          cols: 80,
          rows: 24,
          state: "running",
          startedBy: "user",
          agentInputAt: null,
          offset: 0,
          createdAt: made,
        };
        changed(terminal);
        return { terminal };
      }
      case "terminals.attach":
        return {
          terminal: terminals.find((t) => t.id === params.terminal),
          offset: 0,
          snapshotBytes: 0,
        };
      case "terminals.close":
        terminals = terminals.filter((t) => t.id !== params.terminal);
        fake.emit({
          kind: "event",
          connection,
          name: "terminals.removed",
          data: { terminal: params.terminal as string },
        });
        return {};
      case "terminals.detach":
      case "terminals.input":
        return {};
      case "terminals.resize":
        return { terminal: terminals.find((t) => t.id === params.terminal) };
      case "ports.list": {
        looks();
        const found = ports;
        await Promise.all(held);
        return lookupProblem ?? { ports: found };
      }
    }
  }
  const server: DesktopServer = {
    ...fake.server,
    async request(method, params, options) {
      const reply = await answer(method, params as Record<string, unknown>);
      if (typeof reply === "string")
        return { outcome: "error", connection, code: "refused", message: reply } as RequestOutcome<
          typeof method
        >;
      return reply ? result(reply, connection) : fake.server.request(method, params, options);
    },
  };
  return {
    fake,
    server,
    looks,
    changed,
    /** The terminal that was started last. */
    last: () => terminals.find((t) => t.id === "t" + made)!,
    started: () => made,
    refuse: (message?: string) => (refusal = message),
    holdPorts: (until: Promise<void>) => void held.push(until),
    problem: (message?: string) => (lookupProblem = message),
    listen: (...next: SessionPort[]) => (ports = next),
    end: (patch: Partial<Terminal> = { state: "exited", exit: { code: 3, signal: null } }) => {
      const terminal = terminals.find((t) => t.id === "t" + made)!;
      act(() => changed({ ...terminal, ...patch }));
    },
    reconnect: () => connection++,
    get connection() {
      return connection;
    },
  };
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const pane = () => within(document.querySelector<HTMLElement>("[data-browser-pane]")!);
const status = () =>
  [...document.querySelectorAll('[data-browser-pane] > :first-child [role="status"]')].at(-1)!;
const words = () => status().textContent;
const address = () => screen.getByRole("textbox", { name: "Browser address" });
const terminal = () => document.querySelector("[data-terminal-input]");
/** The clock of the test does not wait for the code of the terminal to load, so this does. */
async function terminalFocused() {
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => expect(document.activeElement).toBe(terminal()));
}
const waiting = "Waiting for localhost:5173. Dev is starting.";
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

async function start({ on = forgeId, browser = true, features = pages, width = 1440 } = {}) {
  const here = computer("local", features);
  const there = computer(forgeId, features);
  const local = localSummary(connectedState(1, "1", features, "local"), { route: 1 });
  const remote = sshSummary(forgeId, "Forge", connectedState(1, "1", features, forgeId), {
    route: 1,
  });
  const machines = fakeMachines([local, remote]);
  machines.part.server = (id) => (id === "local" ? here.server : there.server);
  let view: (view: unknown) => void = () => {};
  const listeners = new Set<(revision: number) => void>();
  let revision = 1;
  let syncing = false;
  function notifyBrowser() {
    revision++;
    for (const listener of listeners) listener(revision);
  }
  const forwards: { id: number; remote: number; family?: number }[] = [];
  const loads: string[] = [];
  let refusesLoads = false;
  const target = { machine: on, session: "s1", route: 1 };
  const shown = (patch: Partial<View>) =>
    act(() =>
      view({
        ...target,
        view: 1,
        load: loads.length + 1,
        state: "loaded",
        title: "",
        address: loads.at(-1) ?? "",
        back: false,
        forward: false,
        ...patch,
      }),
    );
  const request = vi.fn(async (call: Record<string, unknown>): Promise<unknown> => {
    if (call.action === "create") {
      if (syncing) return;
      const { remote, family } = call as { remote: number; family?: number };
      const known = forwards.find((one) => one.remote === remote && one.family === family);
      if (known) return known.id;
      forwards.push({ id: forwards.length + 1, remote, family });
      notifyBrowser();
      return forwards.length;
    }
    if (call.action === "list")
      return {
        machine: call.machine,
        session: call.session,
        route: call.route,
        name: "Forge",
        revision,
        connection: there.connection,
        reason: syncing ? "syncing" : null,
        limit: null,
        windows: false,
        rows: forwards.map(({ id, remote, family }) => ({
          id,
          remote,
          ...(family && { family }),
          local: 40000 + id,
          generation: 1,
          state: "open",
          reason: null,
        })),
      };
    if (call.action === "load") {
      if (refusesLoads) return false;
      loads.push(call.text as string);
      return true;
    }
  });
  const desktop = {
    ...readDesktop({
      browser: browser && {
        request,
        onChange(listener: (revision: number) => void) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        onView: (listener: typeof view) => {
          view = listener;
          return () => {};
        },
      },
    }),
    server: here.server,
    machines: machines.part,
  };
  const workspace = createWorkspace(desktop);
  const app = renderApp({ desktop, workspace, width });
  await waitFor(() => expect(there.fake.waiting()).toContain("directory.subscribe"));
  const entities = [
    machine("server", 1),
    { kind: "project", id: "p1", seq: 1, data: { name: "shop", path: "/code/shop", commands } },
    sessionEntity("s1", 1),
    sessionEntity("s2", 1),
  ] as const;
  await act(async () => {
    for (const { fake } of [there, here]) {
      fake.replyTo("agents.list", result({ agents: [agent("fake", "Fake")] }));
      fake.subscribed(1, { epoch: "e", seq: 1, reset: true, entities: [...entities] });
    }
  });
  await machinesConnected(workspace.source, 2);
  const open = (id: string, machine = on) =>
    act(async () => showView({ kind: "session", id: machine + "/" + id }));
  await open("s1");
  const run = async (name: string) => {
    await app.user.click(button("Terminal commands"));
    await app.user.click(await screen.findByRole("menuitem", { name: new RegExp("^" + name) }));
  };
  return {
    ...app,
    workspace,
    there,
    here,
    loads,
    shown,
    open,
    run,
    request,
    setBrowserSyncing: (pending: boolean) => {
      syncing = pending;
      notifyBrowser();
    },
    refuseLoads: (refuse: boolean) => (refusesLoads = refuse),
    connect: async (connected: boolean) => {
      if (connected) there.reconnect();
      const state = connected
        ? connectedState(there.connection, "1", features, forgeId)
        : sshState(forgeId, { state: "unavailable", connectedBefore: true, message: "lost" });
      act(() => {
        there.fake.setState(state);
        machines.set([local, { ...remote, state }]);
      });
      if (!connected) return;
      await waitFor(() => expect(there.fake.waiting()).toContain("directory.subscribe"));
      await act(async () =>
        there.fake.subscribed(there.connection, { epoch: "e", seq: 1, reset: false, entities: [] }),
      );
    },
  };
}

test("the page opens once when its port appears, through a forward, and the terminal keeps the focus", async () => {
  const { run, there, loads, request } = await start();
  await run("Dev");
  await waitFor(() => expect(words()).toBe(waiting));
  expect(screen.getByRole("tab", { name: "Browser", selected: true })).toBeTruthy();
  await terminalFocused();
  await tick(3000);
  expect(there.looks.mock.calls.length).toBeGreaterThan(3);
  expect(loads).toEqual([]);
  there.listen({ port: 5173, program: "node" });
  await tick(1000);
  expect(loads).toEqual(["http://127.0.0.1:40001/admin"]);
  expect(request).toHaveBeenCalledWith(
    expect.objectContaining({ action: "create", remote: 5173, connection: 1 }),
  );
  expect(document.activeElement).toBe(terminal());
  expect(pane().queryByRole("button", { name: "Stop waiting" })).toBeNull();
  const looks = there.looks.mock.calls.length;
  there.end();
  await tick(10_000);
  expect(there.looks).toHaveBeenCalledTimes(looks);
  expect(loads).toHaveLength(1);
  expect(pane().queryByText(/ended/)).toBeNull();
});

test("a page that answers at the first look opens without a wait, on this computer as it was saved", async () => {
  const { run, here, loads } = await start({ on: "local" });
  here.listen({ port: 5173 });
  const heard: string[] = [];
  const watcher = new MutationObserver(() => {
    const text = document.querySelector("[data-browser-pane]")?.textContent;
    if (text?.includes("Waiting for localhost")) heard.push(text);
  });
  watcher.observe(document.body, { subtree: true, childList: true, characterData: true });
  await run("Dev");
  await waitFor(() => expect(loads).toEqual(["http://localhost:5173/admin"]));
  watcher.disconnect();
  expect(heard).toEqual([]);
});

test("it looks every second, after a minute every five, and never twice at the same time", async () => {
  const { run, here } = await start({ on: "local" });
  await run("Dev");
  await waitFor(() => expect(words()).toBe(waiting));
  here.looks.mockClear();
  await tick(10_000);
  expect(here.looks.mock.calls.length).toBeGreaterThanOrEqual(9);
  expect(here.looks.mock.calls.length).toBeLessThanOrEqual(11);
  await tick(55_000);
  here.looks.mockClear();
  await tick(20_000);
  expect(here.looks.mock.calls.length).toBeGreaterThanOrEqual(3);
  expect(here.looks.mock.calls.length).toBeLessThanOrEqual(5);
  const slow = deferred<void>();
  here.holdPorts(slow.promise);
  await tick(5000);
  here.looks.mockClear();
  await tick(30_000);
  expect(here.looks).not.toHaveBeenCalled();
  slow.resolve();
  await tick(5000);
  expect(here.looks).toHaveBeenCalled();
});

test.each([true, false])(
  "a command that ends first says so, and runs again (bottom pane open: %s)",
  async (open) => {
    const { user, run, there, loads } = await start();
    await run("Dev");
    await waitFor(() => expect(words()).toBe(waiting));
    if (!open) await user.click(button("Close bottom pane"));
    const looks = there.looks.mock.calls.length;
    there.end();
    await tick(0);
    expect(words()).toBe("Dev ended before its page answered. It exited with code 3.");
    expect(there.looks).toHaveBeenCalledTimes(looks + 1);
    expect(status().className).toContain("text-error");
    await tick(5000);
    expect(there.looks).toHaveBeenCalledTimes(looks + 1);

    await user.click(button("Run again"));
    await waitFor(() => expect(words()).toBe(waiting));
    expect(there.started()).toBe(2);
    expect(getLayout().state.bottom).toBe(true);
    await terminalFocused();
    there.listen({ port: 5173 });
    await tick(1000);
    expect(loads).toHaveLength(1);
  },
);

test("Show terminal opens the bottom pane at the terminal that ended", async () => {
  const { user, run, there } = await start();
  await run("Check");
  await run("Dev");
  await waitFor(() => expect(words()).toBe(waiting));
  await user.click(await screen.findByRole("tab", { name: "Check" }));
  await user.click(button("Close bottom pane"));
  there.end({ state: "exited", exit: { code: null, signal: "SIGKILL" } });
  await waitFor(() =>
    expect(words()).toBe("Dev ended before its page answered. It exited with signal SIGKILL."),
  );
  await user.click(button("Show terminal"));
  expect(await screen.findByRole("tab", { name: "Dev, exited", selected: true })).toBeTruthy();
  await user.click(screen.getByRole("tab", { name: "Check" }));
  await user.click(button("Show terminal"));
  expect(screen.getByRole("tab", { name: "Dev, exited", selected: true })).toBeTruthy();
});

test("a lost terminal is said in the words of the terminal", async () => {
  const { run, there } = await start();
  await run("Dev");
  await waitFor(() => expect(words()).toBe(waiting));
  there.end({ state: "lost" });
  await waitFor(() =>
    expect(words()).toBe(
      "Dev ended before its page answered. This terminal was lost when the terminal host stopped.",
    ),
  );
});

test("a server that a command leaves behind still gets its page", async () => {
  const { run, there, loads } = await start();
  await run("Dev");
  await waitFor(() => expect(words()).toBe(waiting));
  there.listen({ port: 5173 });
  there.end({ state: "exited", exit: { code: 0, signal: null } });
  await waitFor(() => expect(loads).toHaveLength(1));
  expect(pane().queryByText(/ended/)).toBeNull();
});

test("Open anyway loads the address at once, and a page that does not open can be tried again", async () => {
  const { user, run, loads, refuseLoads, there } = await start();
  await run("Dev");
  await waitFor(() => expect(words()).toBe(waiting));
  refuseLoads(true);
  await user.click(button("Open anyway"));
  await waitFor(() => expect(words()).toBe("Could not open localhost:5173."));
  expect(loads).toEqual([]);
  const looks = there.looks.mock.calls.length;
  await tick(5000);
  expect(there.looks).toHaveBeenCalledTimes(looks);
  refuseLoads(false);
  await user.click(button("Try again"));
  await waitFor(() => expect(loads).toEqual(["http://127.0.0.1:40001/admin"]));
  expect(document.activeElement).toBe(address());
  expect(pane().queryByRole("button", { name: "Try again" })).toBeNull();
});

test("Stop waiting ends the wait and leaves the focus in the pane", async () => {
  const { user, run, there, loads } = await start();
  await run("Dev");
  await waitFor(() => expect(words()).toBe(waiting));
  await user.click(button("Stop waiting"));
  expect(words()).toBe("Choose a dev server.");
  expect(document.activeElement).toBe(address());
  there.listen({ port: 5173 });
  await tick(10_000);
  expect(loads).toEqual([]);
});

test("up to four other ports of the session are offered, and one of them opens instead", async () => {
  const { user, run, there, loads } = await start();
  there.listen(
    { port: 5174, program: "node" },
    { port: 6001 },
    { port: 6002 },
    { port: 6003 },
    { port: 6004 },
  );
  await run("Dev");
  await user.click(await screen.findByRole("button", { name: "Port 5174 · node" }));
  expect(screen.queryByRole("button", { name: "Port 6004" })).toBeNull();
  await waitFor(() => expect(loads).toEqual(["http://127.0.0.1:40001/"]));
  there.listen({ port: 5173 });
  await tick(10_000);
  expect(loads).toHaveLength(1);
});

test("another address that is typed during the wait opens instead", async () => {
  const { user, run, there, loads } = await start();
  await run("Dev");
  await waitFor(() => expect(words()).toBe(waiting));
  await user.type(address(), "3000{Enter}");
  await waitFor(() => expect(loads).toEqual(["3000"]));
  expect(pane().queryByRole("button", { name: "Stop waiting" })).toBeNull();
  there.listen({ port: 5173 });
  await tick(10_000);
  expect(loads).toHaveLength(1);
});

test.each(["waiting", "ended"])("closing the terminal takes the words away (%s)", async (state) => {
  const { user, run, there } = await start();
  await run("Dev");
  await waitFor(() => expect(words()).toBe(waiting));
  if (state === "ended") {
    there.end();
    await waitFor(() => expect(words()).toContain("Dev ended"));
    await user.click(button("Close Dev"));
  } else {
    await user.click(button("Close Dev"));
    await user.click(within(screen.getByRole("dialog")).getByText("Close"));
  }
  await waitFor(() => expect(words()).toBe("Choose a dev server."));
});

test("closing the tab of the browser ends the wait", async () => {
  const { user, run, there, loads } = await start();
  await run("Dev");
  await waitFor(() => expect(words()).toBe(waiting));
  await user.click(button("Close Browser"));
  act(() => showToolsTab("browser"));
  expect(words()).toBe("Choose a dev server.");
  there.listen({ port: 5173 });
  await tick(5000);
  expect(loads).toEqual([]);
});

test("the wait rests in another session and behind another tab, and goes on when it is seen again", async () => {
  const { run, there, loads, open } = await start();
  await run("Dev");
  await waitFor(() => expect(words()).toBe(waiting));
  for (const [leave, back] of [
    [() => open("s2"), () => open("s1")],
    [async () => act(() => showToolsTab("files")), async () => act(() => showToolsTab("browser"))],
  ] as const) {
    await leave();
    await tick(0);
    there.looks.mockClear();
    await tick(10_000);
    expect(there.looks).not.toHaveBeenCalled();
    await back();
    await waitFor(() => expect(words()).toBe(waiting));
    expect(there.looks).toHaveBeenCalled();
  }
  await open("s2");
  there.listen({ port: 5173 });
  await tick(5000);
  expect(loads).toEqual([]);
  await open("s1");
  await waitFor(() => expect(loads).toHaveLength(1));
});

test("a command that ended or whose terminal was closed meanwhile is known on return", async () => {
  const { run, there, open } = await start();
  await run("Dev");
  await waitFor(() => expect(words()).toBe(waiting));
  await open("s2");
  there.end();
  await open("s1");
  await waitFor(() => expect(words()).toContain("It exited with code 3."));
  await open("s2");
  await there.server.request("terminals.close", { terminal: there.last().id });
  await open("s1");
  await waitFor(() => expect(words()).toBe("Choose a dev server."));
});

test("the wait outlasts a visit to another computer, and the page opens on return", async () => {
  const { run, there, here, loads, open } = await start();
  await run("Dev");
  await waitFor(() => expect(words()).toBe(waiting));
  await open("s1", "local");
  await act(async () => showToolsTab("browser"));
  expect(words()).toBe("Choose a dev server.");
  there.looks.mockClear();
  there.listen({ port: 5173 });
  await tick(5000);
  expect(there.looks).not.toHaveBeenCalled();
  expect(here.looks).not.toHaveBeenCalled();
  expect(loads).toEqual([]);
  await open("s1");
  await waitFor(() => expect(loads).toEqual(["http://127.0.0.1:40001/admin"]));
});

test("a command that ended during a visit to another computer says so on return", async () => {
  const { run, there, open } = await start();
  await run("Dev");
  await waitFor(() => expect(words()).toBe(waiting));
  await open("s1", "local");
  there.end();
  await open("s1");
  const ended = "Dev ended before its page answered. It exited with code 3.";
  await waitFor(() => expect(words()).toBe(ended));
  await open("s1", "local");
  await open("s1");
  await waitFor(() => expect(words()).toBe(ended));
});

test("a lost connection says what it says today, and the wait goes on after it", async () => {
  const { run, there, loads, connect } = await start();
  await run("Dev");
  await waitFor(() => expect(words()).toBe(waiting));
  await connect(false);
  expect(words()).toBe("Offline. Waiting for the connection.");
  expect(pane().queryByRole("button", { name: "Stop waiting" })).toBeNull();
  there.looks.mockClear();
  await tick(5000);
  expect(there.looks).not.toHaveBeenCalled();
  await connect(true);
  await waitFor(() => expect(words()).toBe(waiting));
  there.listen({ port: 5173 });
  await tick(1000);
  expect(loads).toHaveLength(1);
});

test("starting again uses the same tab and goes to the saved address", async () => {
  const { user, run, there, loads, shown } = await start();
  there.listen({ port: 5173 });
  await run("Dev");
  await waitFor(() => expect(loads).toHaveLength(1));
  shown({ address: "http://127.0.0.1:40001/admin/orders" });
  await run("Dev");
  await waitFor(() => expect(loads).toHaveLength(2));
  expect(there.started()).toBe(1);

  there.listen();
  there.end();
  shown({ address: "http://127.0.0.1:40001/admin/orders" });
  await run("Dev");
  await waitFor(() => expect(words()).toBe(waiting));
  expect(there.started()).toBe(2);
  expect(screen.getAllByRole("tab", { name: "Browser" })).toHaveLength(1);
  expect(button("Close browser")).toBeTruthy();
  there.listen({ port: 5173 });
  await tick(1000);
  expect(loads).toHaveLength(3);

  shown({ state: "empty", address: "" });
  await user.click(button("Close Browser"));
  await run("Dev");
  await waitFor(() => expect(loads).toHaveLength(4));
  expect(new Set(loads).size).toBe(1);
});

test("another command with a page takes the place of the wait, and one without leaves it", async () => {
  const { run, there, loads } = await start();
  await run("Dev");
  await waitFor(() => expect(words()).toBe(waiting));
  await run("Check");
  await tick(2000);
  expect(words()).toBe(waiting);
  await run("Docs");
  await waitFor(() => expect(words()).toBe("Waiting for 127.0.0.1:4000. Docs is starting."));
  there.listen({ port: 5173 }, { port: 4000 });
  await tick(1000);
  expect(loads).toEqual(["http://127.0.0.1:40001/"]);
});

test("a refused start opens nothing", async () => {
  const { run, there } = await start();
  there.refuse("No more shells");
  await run("Dev");
  await screen.findByText("No more shells");
  expect(screen.queryByRole("tab", { name: "Browser" })).toBeNull();
  expect(there.looks).not.toHaveBeenCalled();
});

test.each([
  ["an app without a browser pane", { browser: false }],
  ["a connection without the feature", { features: ["folder-commands", "portForwardStreams"] }],
])("%s starts the command and opens nothing", async (_name, options) => {
  const { run, there } = await start(options);
  await run("Dev");
  await terminalFocused();
  expect(there.started()).toBe(1);
  expect(screen.queryByRole("tab", { name: "Browser" })).toBeNull();
  expect(there.looks).not.toHaveBeenCalled();
});

test("the terminal keeps the focus where the tools lie over the conversation", async () => {
  const { run } = await start({ width: 800 });
  await run("Dev");
  await waitFor(() => expect(words()).toBe(waiting));
  await terminalFocused();
});

const page = {
  port: 4321,
  source: "terminal",
  terminal: "t1",
  program: "http.server",
  stopToken: "page",
} as const;
const browserTab = async () => act(async () => showToolsTab("browser"));

async function projectActivity(
  session: string,
  { bottom = false, job = false, reconnect = false } = {},
) {
  const app = await start({ features: [...servers, missionsFeature] });
  const { there, user } = app;
  if (reconnect) {
    await app.connect(false);
    await app.connect(true);
    app.setBrowserSyncing(true);
  }
  const detail = friends().mission;
  const part = { ...detail.parts![0]!, session: "s2" };
  const mission = { ...detail.mission, session: "s1" };
  const place = {
    kind: "mission",
    id: missionId,
    machine: forgeId,
    ...(session === "s2" && { thread: part.id }),
  } as const;
  await act(async () => {
    there.fake.changed(there.connection, "e", 1, 2, [
      {
        kind: "mission",
        id: missionId,
        seq: 2,
        data: { ...mission, done: 1, total: 1, needsYou: 0, newDecisions: 0 },
      },
      sessionEntity("s1", 2, { mission: { id: missionId } }),
      sessionEntity("s2", 2, { mission: { id: missionId, part: part.id } }),
    ]);
    there.changed(terminalRecord({ target: { session } }));
    there.changed(
      terminalRecord({
        target: { session },
        id: "t2",
        name: "Preview",
        ...(job && { job: "Web", startedBy: "agent" }),
      }),
    );
    there.listen(page);
  });
  await act(async () => showView(place));
  if (bottom) act(() => updateLayout((state) => ({ ...state, bottom: true })));
  await waitFor(() => expect(there.fake.waiting()).toContain("missions.get"));
  await act(async () =>
    there.fake.replyTo(
      "missions.get",
      result({ ...detail, mission, parts: [part], files: [] }, there.connection),
    ),
  );
  const id = forgeId + "/" + session;
  const conversation = document.querySelector<HTMLElement>(`[data-conversation="${id}"]`)!;
  await user.click(
    await within(conversation).findByRole("button", {
      name: job ? "1 running" : "Terminals and servers",
    }),
  );
  const dialog = within(await screen.findByRole("dialog", { name: "Running in the background" }));
  return { ...app, dialog, place, id };
}

test.each([
  { session: "s1", bottom: false, job: false },
  { session: "s2", bottom: true, job: false },
  { session: "s2", bottom: false, job: true },
])(
  "project activity opens the selected terminal on its session page ($session, bottom $bottom, job $job)",
  async ({ session, bottom, job }) => {
    const { user, dialog, id, place } = await projectActivity(session, { bottom, job });
    await user.click(await dialog.findByRole("button", { name: /Preview/ }));
    expect(currentView(getHistory())).toEqual({ kind: "session", id });
    expect(getLayout().state.bottom).toBe(true);
    expect(await screen.findByRole("tab", { name: /^Preview/, selected: true })).toBeTruthy();
    act(goBack);
    expect(currentView(getHistory())).toEqual(place);
  },
);

test.each(["s1", "s2"])(
  "project activity opens a forwarded page in its own session (%s)",
  async (session) => {
    const { user, dialog, id, place, request, loads } = await projectActivity(session);
    await user.click(await dialog.findByRole("button", { name: "localhost:4321" }));
    expect(currentView(getHistory())).toEqual({ kind: "session", id });
    expect(await screen.findByRole("tab", { name: "Browser", selected: true })).toBeTruthy();
    await waitFor(() => expect(loads).toEqual(["http://127.0.0.1:40001/"]));
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ action: "load", machine: forgeId, session }),
    );
    act(goBack);
    expect(currentView(getHistory())).toEqual(place);
  },
);

test("after reconnecting, project activity waits for the desktop directory before forwarding", async () => {
  const { user, dialog, id, place, request, loads, setBrowserSyncing } = await projectActivity(
    "s2",
    {
      reconnect: true,
    },
  );
  const target = { machine: forgeId, session: "s2", route: 1 };
  await user.click(await dialog.findByRole("button", { name: "localhost:4321" }));
  expect(request).toHaveBeenCalledWith({ ...target, action: "list" });
  expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ action: "create" }));
  expect(dialog.queryByText("Could not open the page.")).toBeNull();
  expect(currentView(getHistory())).toEqual(place);
  await act(async () => {
    setBrowserSyncing(true);
    setBrowserSyncing(false);
  });
  await waitFor(() => expect(loads).toEqual(["http://127.0.0.1:40001/"]));
  expect(request.mock.calls.filter(([call]) => call.action === "create")).toEqual([
    [{ ...target, action: "create", connection: 2, remote: 4321 }],
  ]);
  expect(currentView(getHistory())).toEqual({ kind: "session", id });
});

test("selecting an address in activity opens the forwarded page, with a retry if loading fails", async () => {
  const { user, there, loads, request, refuseLoads } = await start({ features: servers });
  there.listen({ port: 4321, program: "shop" });
  refuseLoads(true);
  await user.click(button("Servers"));
  const dialog = within(await screen.findByRole("dialog", { name: "Running in the background" }));
  const address = await dialog.findByRole("button", { name: "localhost:4321" });
  await user.click(address);
  expect(await dialog.findByText("Could not open the page.")).toBeTruthy();
  expect(loads).toEqual([]);
  refuseLoads(false);
  await user.click(address);
  await waitFor(() => expect(loads).toEqual(["http://127.0.0.1:40001/"]));
  expect(request).toHaveBeenCalledWith(
    expect.objectContaining({ action: "create", connection: 1, remote: 4321 }),
  );
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Running in the background" })).toBeNull(),
  );
  expect(there.fake.waiting()).not.toContain("ports.stop");
});

test("a scan started before discovery was switched off cannot restore the old rows", async () => {
  const { there } = await start({ features: servers });
  const lookup = deferred<void>();
  there.listen(page);
  there.holdPorts(lookup.promise);
  await browserTab();
  expect(there.looks).toHaveBeenCalledTimes(1);
  act(() =>
    there.fake.changed(1, "e", 1, 2, [
      {
        kind: "settings",
        id: "machine",
        seq: 2,
        data: {
          defaultPermissionMode: "ask",
          defaultProjectTrust: "ask",
          discoverSessionPorts: false,
        },
      },
    ]),
  );
  lookup.resolve();
  await tick(10_000);
  expect(pane().getByText("Find local servers is off.")).toBeTruthy();
  expect(pane().queryByText("localhost:4321")).toBeNull();
  expect(there.looks).toHaveBeenCalledTimes(1);
});

test("the empty browser lists a terminal server and an unrelated folder match and opens through the forward", async () => {
  const { user, there, loads, request, shown } = await start({ features: servers });
  act(() => there.changed(terminalRecord({ name: "Terminal 2", foreground: "runner" })));
  await browserTab();
  await pane().findByText(/Pages will appear/);
  expect(address()).toBeTruthy();
  there.listen(page, { port: 5555, program: "docs" });
  await tick(3000);
  expect(pane().getByText("Terminal 2 · http.server")).toBeTruthy();
  expect(pane().getByText("In the session folder · docs")).toBeTruthy();
  expect(pane().queryByRole("button", { name: "Stop localhost:5555" })).toBeNull();
  await user.click(pane().getByRole("button", { name: "localhost:4321" }));
  await waitFor(() => expect(loads).toEqual(["http://127.0.0.1:40001/"]));
  expect(request).toHaveBeenCalledWith(
    expect.objectContaining({ action: "create", remote: 4321, connection: 1 }),
  );
  shown({ state: "loaded" });
  expect(pane().queryByRole("region", { name: "Servers" })).toBeNull();
  there.looks.mockClear();
  await tick(10_000);
  expect(there.looks).not.toHaveBeenCalled();
});

test("a session terminal is reachable from activity with its running command after switching sessions", async () => {
  const { user, there, open } = await start({ features: servers });
  act(() => {
    there.changed(terminalRecord({ id: "two", name: "Terminal 2", foreground: "runner" }));
    there.changed(terminalRecord({ title: "shop" }));
  });
  await open("s2");
  await open("s1");
  await user.click(await screen.findByRole("button", { name: "1 running" }));
  const activity = within(screen.getByRole("dialog", { name: "Running in the background" }));
  expect(activity.getByRole("button", { name: /Terminal 1 Ready · shop/ })).toBeTruthy();
  await user.click(activity.getByRole("button", { name: /Terminal 2 Running · runner/ }));
  await act(() => vi.dynamicImportSettled());
  expect(await screen.findByRole("tab", { name: "Terminal 2", selected: true })).toBeTruthy();
  expect(there.started()).toBe(0);
});

test("activity and the empty browser share one lookup and one stop that refreshes every closed port", async () => {
  const { user, there, loads } = await start({ features: servers });
  const lookup = deferred<void>();
  there.listen(page, { ...page, port: 4322, stopToken: "second" });
  there.holdPorts(lookup.promise);
  await browserTab();
  await user.click(button("Servers"));
  await tick(9000);
  expect(there.looks).toHaveBeenCalledTimes(1);
  lookup.resolve();
  await tick(0);
  const dialog = within(screen.getByRole("dialog", { name: "Running in the background" }));
  const stop = dialog.getByRole("button", { name: "Stop localhost:4321" });
  stop.focus();
  await user.keyboard(" ");
  expect(dialog.getByText("Stopping…")).toBeTruthy();
  expect(pane().getByText("Stopping…")).toBeTruthy();
  expect(there.fake.requests.filter(({ method }) => method === "ports.stop")).toMatchObject([
    { params: { session: "s1", stopToken: "page" }, options: { connection: 1 } },
  ]);
  there.listen();
  await act(async () => there.fake.replyTo("ports.stop", result({})));
  expect(dialog.queryByText(/localhost:432/)).toBeNull();
  expect(pane().queryByText(/localhost:432/)).toBeNull();
  expect(there.looks).toHaveBeenCalledTimes(2);
  expect(loads).toEqual([]);
});

test("forwarding off leaves Stop available and discovery off clears rows without disabling manual entry", async () => {
  const { user, there, loads, run } = await start({ features: servers });
  const settings = (seq: number, forward: boolean, discover: boolean) =>
    act(() =>
      there.fake.changed(1, "e", seq - 1, seq, [
        {
          kind: "settings",
          id: "machine",
          seq,
          data: {
            defaultPermissionMode: "ask",
            defaultProjectTrust: "ask",
            allowPortForwardStreams: forward,
            discoverSessionPorts: discover,
          },
        },
      ]),
    );
  settings(2, false, true);
  there.listen(page);
  await browserTab();
  await waitFor(() =>
    expect(pane().getByRole("button", { name: "localhost:4321" }).hasAttribute("disabled")).toBe(
      true,
    ),
  );
  expect(pane().getByRole("button", { name: "Stop localhost:4321" }).hasAttribute("disabled")).toBe(
    false,
  );
  settings(3, true, false);
  expect(await pane().findByText("Find local servers is off.")).toBeTruthy();
  expect(pane().queryByText("localhost:4321")).toBeNull();
  there.looks.mockClear();
  await run("Dev");
  await tick(10_000);
  expect(there.looks).not.toHaveBeenCalled();
  await user.type(address(), "3000{Enter}");
  await waitFor(() => expect(loads).toEqual(["3000"]));
  settings(4, true, true);
  await pane().findByText("localhost:4321");
});

test("a failed lookup can be retried, and a late lookup is discarded after leaving the session", async () => {
  const { user, there, open } = await start({ features: servers });
  there.problem("lookup failed");
  await browserTab();
  expect(await pane().findByText(/Could not look up local servers/)).toBeTruthy();
  there.problem();
  const lookup = deferred<void>();
  there.holdPorts(lookup.promise);
  there.listen(page);
  await user.click(pane().getByRole("button", { name: "Retry" }));
  there.listen({ port: 1234, source: "agent" });
  await open("s2");
  await browserTab();
  lookup.resolve();
  await tick(0);
  expect(pane().queryByText("localhost:4321")).toBeNull();
  expect(pane().getByText("localhost:1234")).toBeTruthy();
});

test("a previous connection's late listener cannot supply a stop on a new connection", async () => {
  const { there, connect } = await start({ features: servers });
  const lookup = deferred<void>();
  there.holdPorts(lookup.promise);
  there.listen(page);
  await browserTab();
  await connect(false);
  there.listen({ port: 1234 });
  await connect(true);
  lookup.resolve();
  await pane().findByText("localhost:1234");
  expect(pane().queryByText("localhost:4321")).toBeNull();
  expect(pane().queryByRole("button", { name: /Stop localhost/ })).toBeNull();
});

test("the older browser keeps manual address entry without advertising listener stops", async () => {
  const { user, there, loads } = await start();
  there.listen(page);
  await browserTab();
  expect(pane().queryByRole("region", { name: "Servers" })).toBeNull();
  await user.type(address(), "4321{Enter}");
  await waitFor(() => expect(loads).toEqual(["4321"]));
  expect(there.looks).not.toHaveBeenCalled();
});
