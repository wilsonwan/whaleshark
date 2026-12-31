import { deferred } from "../test/agents";
import { currentView, getHistory } from "../test/app";
import { act, render, screen, within, fireEvent } from "@testing-library/react";
import { test, expect, vi, afterEach } from "vite-plus/test";
import { computerUseFeature, computerProcessesFeature } from "@whaleshark/protocol";
import { SourceProvider, ok, failed, type SessionSource, type ConnectionStatus } from "../sessions";
import { createMockSource, project, session } from "../test/sessions";
import { connectedState } from "../test/server";
import { computerWarning } from "./computer-use";
import { MachineChoice } from "./MachineChoice";
import { setupUser } from "../test/fast-clock";
import { InUseNow } from "../settings";

afterEach(() => {
  vi.useRealTimers();
});
function show(features: string[], processes?: SessionSource["computerProcesses"]) {
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("s", { title: "Check the photos" })],
  });
  const status: ConnectionStatus = {
    source: "server",
    state: connectedState(1, "1.0.0", features),
    machine: "Studio",
    live: true,
    tooOld: false,
  };
  source.getConnection = () => status;
  const read = vi.fn(async () =>
    ok({
      sessions: [{ session: "s", bytes: 8000000 }],
      memory: 97,
      lowMemory: true,
      lowDisk: true,
      other: { bytes: 2000000 },
    }),
  );
  source.computerUse = read;
  if (processes) source.computerProcesses = processes;
  const view = render(
    <SourceProvider source={source}>
      <InUseNow machine="local" />
    </SourceProvider>,
  );
  return { view, read, status, source };
}
test("older servers have no section and no request", () => {
  const { view, read } = show([]);
  expect(read).not.toHaveBeenCalled();
  expect(view.container.textContent).toBe("");
});
test("polls only while open, leaves missing values out and keeps one warning for the picker", async () => {
  vi.useFakeTimers();
  const { read, status, view } = show([computerUseFeature]);
  await act(() => vi.advanceTimersByTimeAsync(1999));
  expect(read).toHaveBeenCalledTimes(1);
  expect(screen.getByText("97%")).toBeTruthy();
  expect(screen.queryByText("Processor")).toBeNull();
  expect(screen.getByRole("button", { name: "Check the photos" })).toBeTruthy();
  expect(screen.getByText("Everything else")).toBeTruthy();
  expect(screen.getByText("Disk and memory almost full")).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(1));
  view.unmount();
  await vi.advanceTimersByTimeAsync(5000);
  expect(read).toHaveBeenCalledTimes(2);
  expect(computerWarning(status)).toBe("Disk and memory almost full");
});

test("the new session picker shows the last warning without polling", async () => {
  const user = setupUser();
  const { source, view, read, status } = show([computerUseFeature]);
  await screen.findByText("Disk and memory almost full");
  view.unmount();
  const state = source.getState()!;
  const machines = [
    {
      id: "local",
      name: "Studio",
      kind: "local" as const,
      active: true,
      connection: status,
      settings: null,
      archivedCount: 0,
    },
  ];
  const snapshot = { ...state, machines };
  source.getState = () => snapshot;
  source.forMachine = () => source;
  render(
    <SourceProvider source={source}>
      <MachineChoice compact onChoose={() => {}} />
    </SourceProvider>,
  );
  await user.click(screen.getByRole("combobox", { name: "Connection" }));
  expect(await screen.findByText("Disk and memory almost full")).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(1);
});

test("opening a row takes the person to that session", async () => {
  const user = setupUser();
  show([computerUseFeature]);
  await user.click(await screen.findByRole("button", { name: "Check the photos" }));
  expect(currentView(getHistory())).toMatchObject({ kind: "session", id: "s" });
});

const worker = {
  id: "7-1",
  pid: 7,
  name: "builder",
  session: "s",
  kind: "agent" as const,
  stopToken: "only-this",
  bytes: 2000000,
  processor: 140,
  cpuMs: 100,
  readBytes: 0,
};
const features = [computerUseFeature, computerProcessesFeature];
test("history follows the selected window, counts work once and keeps finished programs without controls", async () => {
  vi.useFakeTimers();
  let sampledAt = 1000;
  let processes = [worker];
  const read = vi.fn(async () => ok({ sampledAt, processes }));
  const { view } = show(features, read);
  const advance = () => act(() => vi.advanceTimersByTimeAsync(1000));
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(screen.getByRole("button", { name: "15 min" }).getAttribute("aria-pressed")).toBe("true");
  processes = [{ ...worker, readBytes: 2200000, cpuMs: 1500 }];
  sampledAt += 1000;
  await advance();
  expect(screen.getAllByText("2 MB/s").length).toBeGreaterThan(0);
  expect(screen.getByText("1.40 s")).toBeTruthy();
  processes = [];
  sampledAt += 6 * 60000;
  await advance();
  expect(screen.getByText("builder · Finished")).toBeTruthy();
  expect(screen.getByText("No running processes.")).toBeTruthy();
  expect(screen.queryByText("Interrupt")).toBeNull();
  fireEvent.click(screen.getByText("5 min"));
  expect(screen.queryByText(/Finished/)).toBeNull();
  fireEvent.click(screen.getByText("1 hour"));
  expect(screen.getByText(/Finished/)).toBeTruthy();
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  fireEvent(document, new Event("visibilitychange"));
  await advance();
  expect(read).toHaveBeenCalledTimes(3);
  hidden.mockRestore();
  fireEvent(document, new Event("visibilitychange"));
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(read).toHaveBeenCalledTimes(4);
  view.unmount();
  await advance();
  expect(read).toHaveBeenCalledTimes(4);
});

test("both signals require confirmation, Escape cancels and only a confirmed exit is successful", async () => {
  const user = setupUser();
  let processes = [worker];
  const { source } = show(features, async () => ok({ sampledAt: Date.now(), processes }));
  const stop = vi
    .spyOn(source, "stopProcess")
    .mockResolvedValueOnce(failed("Still running"))
    .mockImplementation(async () => {
      processes = [];
      return ok(undefined);
    });
  await user.click(await screen.findByText("View processes"));
  expect(screen.getByText("Show all processes")).toBeTruthy();
  await user.click(screen.getByText("Interrupt"));
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("builder (PID 7) · Check the photos · Studio");
  expect(dialog.textContent).toContain("lose unfinished work");
  await user.keyboard("{Escape}");
  expect(stop).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Interrupt" }));
  await user.click(within(screen.getByRole("dialog")).getByText("Interrupt"));
  expect(await screen.findByText("Still running")).toBeTruthy();
  expect(stop).toHaveBeenCalledExactlyOnceWith({
    session: "s",
    stopToken: "only-this",
    action: "interrupt",
  });
  await user.click(screen.getByText("Force stop"));
  await user.click(within(screen.getByRole("dialog")).getByText("Force stop"));
  expect(stop).toHaveBeenLastCalledWith({ session: "s", stopToken: "only-this", action: "force" });
  expect(await screen.findByText("builder stopped.")).toBeTruthy();
  expect(await screen.findByText("No running processes.")).toBeTruthy();
});

test("a failed reading offers retry, and summary-only servers never receive a process call", async () => {
  const read = vi
    .fn<SessionSource["computerProcesses"]>()
    .mockResolvedValueOnce(failed("Cannot measure"))
    .mockResolvedValue(ok({ sampledAt: 1, processes: [] }));
  const older = show([computerUseFeature], read);
  await screen.findByText("Everything else");
  expect(read).not.toHaveBeenCalled();
  older.view.unmount();
  show(features, read);
  expect(await screen.findByText("Cannot measure")).toBeTruthy();
  fireEvent.click(screen.getByText("Retry"));
  expect(await screen.findByText("No running processes.")).toBeTruthy();
});

test("ranking and tree distinguish reused process numbers, fold children and put busy branches first", async () => {
  vi.useFakeTimers();
  let id = "7-1";
  const { view } = show(features, async () =>
    ok({
      sampledAt: Date.now(),
      processes: [
        { id: "quiet", pid: 13, name: "quiet", kind: "server", processor: 1 },
        { id: "shell", pid: 8, name: "shell", kind: "terminal", session: "s", processor: 0 },
        { ...worker, id, parent: "shell" },
      ],
    }),
  );
  await act(() => vi.advanceTimersByTimeAsync(0));
  const tree = within(screen.getByRole("table", { name: "Running processes" }));
  expect(tree.getAllByRole("row")[1]?.textContent).toContain("shell");
  fireEvent.click(tree.getByLabelText("Toggle shell"));
  expect(tree.queryByText("builder")).toBeNull();
  fireEvent.click(tree.getByLabelText("Toggle shell"));
  expect(tree.getByText("builder")).toBeTruthy();
  id = "7-2";
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(screen.getByText("builder · Finished")).toBeTruthy();
  expect(tree.getAllByText("Force stop")).toHaveLength(1);
  view.unmount();
});

test("a late process reading cannot replace the one after the page becomes visible again", async () => {
  const pending = deferred<Awaited<ReturnType<SessionSource["computerProcesses"]>>>();
  const read = vi
    .fn<SessionSource["computerProcesses"]>()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValue(ok({ sampledAt: 2000, processes: [] }));
  const { view } = show(features, read);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  fireEvent(document, new Event("visibilitychange"));
  hidden.mockRestore();
  fireEvent(document, new Event("visibilitychange"));
  await screen.findByText("No running processes.");
  await act(async () => {
    pending.resolve(ok({ sampledAt: 1000, processes: [worker] }));
    await pending.promise;
  });
  expect(screen.queryByText("Interrupt")).toBeNull();
  expect(screen.getByText("No running processes.")).toBeTruthy();
  view.unmount();
});

test("new programs keep measured totals and contribute their observed processor time", async () => {
  vi.useFakeTimers();
  let tick = 0;
  show(features, async () => {
    const n = tick++;
    return ok({
      sampledAt: 1000 * n,
      processes: [
        { ...worker, readBytes: n * 500, writtenBytes: 0, cpuMs: 90000 + n * 1400 },
        { id: "build-" + n, pid: 8, name: "build" + n, kind: "child", cpuMs: 300 },
      ],
    });
  });
  const value = (name: string) =>
    screen.getByText(name, { selector: "dt" }).nextElementSibling?.textContent;
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(value("Disk writes")).toBe("—");
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(value("Processor")).toBe("140%");
  expect(value("Disk reads")).toBe("500 B/s");
  expect(value("Disk writes")).toBe("0 B/s");
  for (const label of ["Processor", "Disk activity"]) {
    const chart = screen.getByRole("img", { name: label + " over time" });
    expect(chart.lastElementChild?.getAttribute("style")).toContain("100%");
  }
  const history = within(screen.getByRole("table", { name: "Programs by processor time" }));
  expect(history.getByRole("row", { name: /build1 · Finished/ }).textContent).toContain("0.30 s");
  expect(history.getByRole("row", { name: /build0 · Finished/ }).textContent).not.toContain(
    "0.30 s",
  );
  expect(history.getByText("2.80 s")).toBeTruthy();
});

test("a short-lived program between readings ranks even if it is already gone", async () => {
  vi.useFakeTimers();
  let tick = 0;
  show(features, async () =>
    ok({ sampledAt: tick * 1000, processes: tick++ === 1 ? [worker] : [] }),
  );
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(screen.getByText("builder · Finished")).toBeTruthy();
  expect(screen.getByText("0.10 s")).toBeTruthy();
});

test("a focused process action survives a change in the busiest branch", async () => {
  vi.useFakeTimers();
  let processor = 1;
  show(features, async () =>
    ok({
      sampledAt: Date.now(),
      processes: [
        { id: "other", pid: 8, name: "other", kind: "terminal", processor },
        { id: "shell", pid: 9, name: "shell", kind: "terminal", processor: 0 },
        { ...worker, parent: "shell" },
      ],
    }),
  );
  await act(() => vi.advanceTimersByTimeAsync(0));
  const tree = within(screen.getByRole("table", { name: "Running processes" }));
  const button = tree.getByText("Interrupt");
  button.focus();
  expect(tree.getAllByRole("row")[1]?.textContent).toContain("shell");
  processor = 200;
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(tree.getAllByRole("row")[1]?.textContent).toContain("other");
  expect(document.activeElement === button).toBe(true);
});
