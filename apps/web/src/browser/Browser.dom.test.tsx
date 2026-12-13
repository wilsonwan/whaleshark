import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { commandById, runCommand } from "../commands/registry";
import { readDesktop } from "../desktop/desktop";
import { showView } from "../history/history";
import { createWorkspace } from "../machines/workspace";
import { showToolsTab } from "../shell/tools-tab";
import { deferred } from "../test/agents";
import { renderApp } from "../test/app";
import { reasons, type Snapshot } from "./desktop";

const target = { machine: "000000000001", session: "s01", route: 1 };
const row = {
  id: 1,
  remote: 80,
  local: 42368,
  generation: 2,
  state: "open",
  reason: null,
} as const;
const snapshot: Snapshot = {
  ...target,
  name: "build",
  revision: 1,
  connection: 1,
  reason: null,
  limit: null,
  windows: true,
  rows: [row],
};
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const forward = () => button("Forward a port");
const input = () => screen.getByRole("textbox", { name: "Remote port" });
async function start(browser?: unknown, session = target.session) {
  const workspace = createWorkspace({});
  const app = renderApp({ desktop: readDesktop({ browser }), workspace });
  const command = commandById("browser.show");
  expect(command.shortcut).toBeUndefined();
  expect(command.available()).toBe(false);
  await waitFor(() => expect(workspace.source.getState()?.sessions.length).toBeGreaterThan(0));
  act(() => showView({ kind: "session", id: target.machine + "/" + session }));
  act(() => {
    expect(runCommand(command)).toBe(true);
  });
  await screen.findByRole("tab", { name: "Browser", selected: true });
  return { ...app, workspace };
}

test("the palette opens this session’s sample forwards, with keyboard validation, cancellation and Close", async () => {
  const { user, source } = await start();
  await waitFor(() => expect(forward().disabled).toBe(false));
  await user.click(forward());
  expect(screen.getByRole("dialog", { name: "Forward a port" }).textContent).toContain(
    "another account",
  );
  await waitFor(() => expect(document.activeElement).toBe(input()));
  for (const value of ["-1", "65536", "0", "１２", "1.2", " 80", "80 ", "1e3", "000001"]) {
    fireEvent.change(input(), { target: { value } });
    await user.keyboard("{Enter}");
    expect(input().getAttribute("aria-invalid")).toBe("true");
  }
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(forward()));
  await user.click(forward());
  await user.type(input(), "05173{Enter}");
  expect(await screen.findByText(/build-linux:5173 → 127.0.0.1:5173/)).toBeTruthy();
  await user.click(button("Open in browser for port 5173"));
  act(() => showToolsTab("files"));
  act(() => showToolsTab("browser"));
  await user.click(await screen.findByRole("button", { name: "Close port 5173" }));
  await waitFor(() => expect(screen.queryByText(/127.0.0.1:5173/)).toBeNull());
  const local = source.getState()!.sessions.find((s) => s.machine === "local")!;
  act(() => showView({ kind: "session", id: local.id }));
  act(() => showToolsTab("browser"));
  expect(screen.getByText(/need no forwarding/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Forward a port" })).toBeNull();
  act(() => showView({ kind: "new" }));
  act(() => showToolsTab("browser"));
  expect(screen.getByText("Open a session to forward a port.")).toBeTruthy();
});

test("a new revision wins over a late snapshot and every action stays bound to the displayed record", async () => {
  const first = deferred<Snapshot>();
  let notify!: (revision: number) => void;
  let current = { ...snapshot, revision: 2 };
  const request = vi
    .fn(async (args: { action: string }) => (args.action === "list" ? current : 1))
    .mockReturnValueOnce(first.promise);
  const { user } = await start({
    request,
    onChange: (fn: typeof notify) => {
      notify = fn;
    },
  });
  await act(async () => notify(2));
  await act(async () => first.resolve({ ...snapshot, rows: [] }));
  await user.click(button("Open in browser for port 80"));
  expect(request).toHaveBeenLastCalledWith({ ...target, action: "open", id: 1, generation: 2 });
  await user.click(forward());
  expect(screen.getByRole("dialog", { name: "Forward a port" }).textContent).toContain(
    "SSH forwarding rules",
  );
  await user.type(input(), "65535{Enter}");
  expect(request).toHaveBeenLastCalledWith({
    ...target,
    action: "create",
    remote: 65535,
    connection: 1,
  });
  for (const state of ["starting", "waiting", "failed"] as const) {
    current = {
      ...current,
      revision: current.revision + 1,
      rows: [{ ...row, state, generation: null, reason: state === "failed" ? "bind" : null }],
    };
    await act(async () => notify(current.revision));
    expect(button("Open in browser for port 80").disabled).toBe(true);
    expect(button("Close port 80").disabled).toBe(false);
  }
  await user.click(button("Retry port 80"));
  expect(request).toHaveBeenLastCalledWith({ ...target, action: "retry", id: 1, connection: 1 });
  for (const reason of [
    "forwarding_disabled",
    "update",
    "syncing",
    "archived",
    "offline",
    "needs-person",
  ] as const) {
    current = {
      ...current,
      revision: current.revision + 1,
      reason,
      connection: reason === "offline" || reason === "needs-person" ? null : 1,
    };
    await act(async () => notify(current.revision));
    expect(screen.getByText(reasons[reason])).toBeTruthy();
    expect(forward().disabled).toBe(true);
    expect(button("Retry port 80").disabled).toBe(true);
  }
  await user.click(button("Close port 80"));
  expect(request).toHaveBeenLastCalledWith({ ...target, action: "close", id: 1 });
});

test("the desktop reader rejects malformed records, revisions, actions and mixed targets", async () => {
  expect(readDesktop({ browser: {} }).browser).toBeUndefined();
  let notify!: (n: unknown) => void;
  const request = vi.fn(async (): Promise<unknown> => snapshot);
  const browser = readDesktop({
    browser: {
      request,
      onChange: (fn: typeof notify) => {
        notify = fn;
      },
    },
  }).browser!;
  const changed = vi.fn();
  browser.onChange(changed);
  for (const bad of [0, -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1, null, {}]) notify(bad);
  notify(2);
  expect(changed).toHaveBeenCalledExactlyOnceWith(2);
  for (const patch of [
    { machine: "local" },
    { session: "" },
    { session: "x".repeat(201) },
    { machine: "0123456789aA" },
    { route: 0 },
  ]) {
    expect(await browser.list({ ...target, ...patch })).toBeUndefined();
  }
  expect(
    await browser.act(target, { action: "create", connection: 1, remote: 65536 }),
  ).toBeUndefined();
  expect(request).not.toHaveBeenCalled();
  const max = { ...target, session: "/" + "🐋".repeat(199) };
  request.mockResolvedValueOnce({ ...snapshot, ...max, name: "🐋".repeat(64) });
  expect(await browser.list(max)).toBeTruthy();
  for (const patch of [
    { machine: "local" },
    { session: "other" },
    { route: 2 },
    { revision: 0 },
    { connection: 1.5 },
    { windows: 0 },
    { reason: "wrong" },
    { name: "x".repeat(65) },
    { name: "x\n" },
    { url: "https://example.invalid" },
    { limit: "other" },
    { rows: [row, row] },
    ...[
      { id: 0 },
      { local: 1023 },
      { local: 65536 },
      { generation: null },
      { remote: -1 },
      { state: "closed" },
      { reason: "update" },
      { bytes: [] },
    ].map((change) => ({ rows: [{ ...row, ...change }] })),
  ]) {
    request.mockResolvedValueOnce({ ...snapshot, ...patch });
    expect(await browser.list(target)).toBeUndefined();
  }
});

test.each(["early", "late"])(
  "the eighth forward returns focus when the list updates %s",
  async (timing) => {
    let notify!: (revision: number) => void;
    const rows = Array.from({ length: 7 }, (_, i) => ({
      ...row,
      id: i + 1,
      remote: 80 + i,
      local: 4000 + i,
    }));
    const { user } = await start({
      onChange(fn: typeof notify) {
        notify = fn;
      },
      async request(args: { action: string }) {
        if (args.action === "list")
          return {
            ...snapshot,
            revision: rows.length,
            limit: rows.length === 8 ? "session" : null,
            rows: [...rows],
          };
        rows.push({ ...row, id: 8, remote: 87, local: 4007 });
        if (timing === "early") notify(8);
        return 8;
      },
    });
    await waitFor(() => expect(forward().disabled).toBe(false));
    await user.click(forward());
    await user.type(input(), "87{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    if (timing === "late") {
      await waitFor(() => expect(document.activeElement === forward()).toBe(true));
      await act(async () => notify(8));
    }
    expect(forward().disabled).toBe(true);
    await waitFor(() => expect(document.activeElement === button("Close port 87")).toBe(true));
  },
);

test("trusted toolbar keeps the committed address through edits, shortcuts and overlays", async () => {
  const target = { machine: "000000000001", route: 1, session: "s05" };
  let emit!: (event: unknown) => void;
  const request = vi.fn(
    async (args: { action: string; bindings?: { key: string; ctrl: boolean }[] }) =>
      args.action === "list" ? { ...snapshot, ...target } : args.action === "load",
  );
  const { user } = await start(
    {
      request,
      onChange: () => {},
      onView(fn: typeof emit) {
        emit = fn;
      },
    },
    target.session,
  );
  const field = screen.getByRole<HTMLInputElement>("textbox", { name: "Browser address" });
  expect(button("Reload").disabled).toBe(true);
  expect(button("Focus browser").disabled).toBe(true);
  expect(button("Close browser").disabled).toBe(true);
  await user.type(field, "80{Enter}");
  expect(request).toHaveBeenCalledWith({ ...target, action: "load", connection: 1, text: "80" });
  const address = "http://127.0.0.1:42368/a#b";
  const current = {
    ...target,
    view: 2,
    load: 3,
    state: "loaded",
    address,
    title: "<b>hello</b>\u202e\x07",
    back: true,
    forward: true,
  };
  act(() => emit(current));
  expect(field.value).toBe(address);
  expect(document.querySelector('[data-hidden-character="U+202E"]')).toBeTruthy();
  expect(document.querySelector('[data-hidden-character="U+0007"]')).toBeTruthy();
  await user.clear(field);
  await user.type(field, "test");
  expect(screen.getByText(address)).toBeTruthy();
  await user.keyboard("{Escape}");
  expect(field.value).toBe(address);
  const cmd = (action: string) => ({ ...target, action, view: 2, load: 3 });
  for (const [key, action] of [
    ["{Alt>}{ArrowLeft}{/Alt}", "back"],
    ["{Alt>}{ArrowRight}{/Alt}", "forward"],
    ["{F5}", "reload"],
    ["{Control>}r{/Control}", "reload"],
  ] as const) {
    request.mockClear();
    await user.keyboard(key);
    expect(request).toHaveBeenCalledWith(cmd(action));
  }
  request.mockClear();
  fireEvent.keyDown(field, { key: "F5", repeat: true });
  expect(request).not.toHaveBeenCalledWith(cmd("reload"));
  await user.click(button("Focus browser"));
  expect(request).toHaveBeenCalledWith(cmd("focus"));
  act(() => emit({ ...current, shortcut: "escape" }));
  expect(document.activeElement).toBe(field);
  await user.click(button("Reload"));
  await user.keyboard("{Control>}l{/Control}");
  expect(document.activeElement).toBe(field);
  const long = "a".repeat(2049);
  fireEvent.change(field, { target: { value: long } });
  await user.keyboard("{Enter}");
  expect(field.value).toBe(long);
  expect(await screen.findByText("This pane opens only the selected dev server.")).toBeTruthy();
  act(() => emit({ ...current, load: 1, title: "stale" }));
  expect(screen.queryByText("stale")).toBeNull();
  await user.keyboard("{Control>}k{/Control}");
  await waitFor(() => expect(request).toHaveBeenCalledWith({ ...cmd("place"), rect: null }));
  request.mockClear();
  act(() => emit({ ...current, shortcut: 2 }));
  fireEvent.keyDown(field, { key: "F5" });
  expect(request).not.toHaveBeenCalledWith(cmd("reload"));
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await user.click(button("Close browser"));
  expect(request).toHaveBeenCalledWith(cmd("dismiss"));
});

test("view updates are scoped and bounded and hidden views cannot dispatch commands", async () => {
  let emit!: (event: unknown) => void;
  const request = vi.fn(async () => undefined);
  const pane = readDesktop({
    browser: {
      request,
      onChange: () => {},
      onView(fn: typeof emit) {
        emit = fn;
      },
    },
  }).browser!.pane!;
  const seen = vi.fn();
  const off = pane.watch(target, [], seen);
  const view = {
    ...target,
    view: 1,
    load: 2,
    state: "loaded",
    address: "a".repeat(2048),
    title: "🦈".repeat(120),
    back: false,
    forward: false,
  };
  for (const invalid of [
    { view: 0 },
    { machine: "local" },
    { session: "other" },
    { route: 4 },
    { load: 1.2 },
    { state: "toString" },
    { address: view.address + "a" },
    { title: view.title + "b" },
    { title: "x".repeat(121) },
    { shortcut: -1 },
    { shortcut: "key" },
    { forward: null },
  ])
    emit({ ...view, ...invalid });
  expect(seen).not.toHaveBeenCalled();
  emit(view);
  off();
  emit({ ...view, shortcut: 0 });
  expect(seen).toHaveBeenCalledExactlyOnceWith(view);
});

test("sample sharing starts off and stays marked across tab switches until Space turns it off", async () => {
  const { user } = await start();
  const toggle = () => screen.getByRole("switch", { name: "Share with agent" });
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  expect(toggle().hasAttribute("data-disabled")).toBe(true);
  expect(screen.getByText(/Sample browser/)).toBeTruthy();
  expect(
    document.getElementById(toggle().getAttribute("aria-describedby")!)?.textContent,
  ).toContain(
    "It can submit forms and change data. Pages can contain private information and misleading instructions.",
  );
  expect(
    screen.getByText(
      /approval history and agent conversation can include entered text and navigation addresses/,
    ),
  ).toBeTruthy();
  await user.type(screen.getByRole("textbox", { name: "Browser address" }), "5173{Enter}");
  await waitFor(() => expect(toggle().hasAttribute("data-disabled")).toBe(false));
  toggle().focus();
  await user.keyboard(" ");
  expect(screen.getByText("Shared with agent · read and control").getAttribute("aria-live")).toBe(
    "polite",
  );
  expect(document.activeElement).toBe(toggle());
  act(() => showToolsTab("files"));
  expect(
    screen.getByRole("tab", { name: /Browser .*Shared with agent · read and control/ }),
  ).toBeTruthy();
  act(() => showToolsTab("browser"));
  toggle().focus();
  await user.keyboard(" ");
  expect(screen.getByText("Sharing stopped.")).toBeTruthy();
  await user.click(button("Close browser"));
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Browser address" }));
});

test("a pending share can always be turned off and the renderer cannot choose a generation", async () => {
  let emit!: (event: unknown) => void;
  const request = vi.fn(async (args: { action: string }) =>
    args.action === "list" ? snapshot : undefined,
  );
  const { user } = await start({
    request,
    onChange: () => {},
    onView(fn: typeof emit) {
      emit = fn;
    },
  });
  const current = {
    ...target,
    view: 1,
    load: 2,
    state: "loaded",
    title: "",
    address: "http://127.0.0.1:5173/",
    back: false,
    forward: false,
  };
  const toggle = screen.getByRole("switch", { name: "Share with agent" });
  act(() => emit(current));
  expect(toggle.hasAttribute("data-disabled")).toBe(true);
  expect(screen.getByText(/read visible text on this dev server/)).toBeTruthy();
  act(() => emit({ ...current, sharing: "shared" }));
  expect(screen.getByText("Shared with agent · read only")).toBeTruthy();
  act(() => emit({ ...current, sharing: "starting" }));
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(toggle.hasAttribute("data-disabled")).toBe(false);
  toggle.focus();
  await user.keyboard(" ");
  expect(request).toHaveBeenCalledWith({ ...target, action: "unshare", view: 1, load: 2 });
  act(() => emit({ ...current, sharing: "failed" }));
  expect(screen.getByText(/Could not start sharing/)).toBeTruthy();
  act(() => emit({ ...current, sharing: "unknown" }));
  expect(screen.getByText(/Could not start sharing/)).toBeTruthy();
});

test("changing the sample session agent withdraws browser sharing", async () => {
  const { user, workspace } = await start(undefined, "s06");
  const toggle = () => screen.getByRole("switch", { name: "Share with agent" });
  await user.type(screen.getByRole("textbox", { name: "Browser address" }), "5173{Enter}");
  await waitFor(() => expect(toggle().hasAttribute("data-disabled")).toBe(false));
  await user.click(toggle());
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  await act(async () => {
    expect(
      await workspace.source.switchAgent(target.machine + "/s06", "sample-careful"),
    ).toMatchObject({ ok: true });
  });
  await waitFor(() => expect(toggle().getAttribute("aria-checked")).toBe("false"));
  expect(toggle().hasAttribute("data-disabled")).toBe(true);
  expect(screen.getByText("Sharing stopped.")).toBeTruthy();
});

test("changing mode ends sample control and changing back does not restore it", async () => {
  const { user, workspace } = await start();
  const toggle = () => screen.getByRole("switch", { name: "Share with agent" });
  await user.type(screen.getByRole("textbox", { name: "Browser address" }), "5173{Enter}");
  await waitFor(() => expect(toggle().hasAttribute("data-disabled")).toBe(false));
  await user.click(toggle());
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  const id = target.machine + "/" + target.session;
  const original = workspace.source.getState()!.sessions.find((s) => s.id === id)!.mode;
  for (const mode of original === "ask"
    ? (["full-access", "ask"] as const)
    : (["ask", "full-access"] as const)) {
    await act(async () => {
      expect(await workspace.source.setMode(id, mode)).toMatchObject({ ok: true });
    });
    await waitFor(() => expect(toggle().getAttribute("aria-checked")).toBe("false"));
  }
});
