import { currentView, getHistory } from "../test/app";
import { act, render, screen } from "@testing-library/react";
import { test, expect, vi, afterEach } from "vite-plus/test";
import { computerUseFeature } from "@whaleshark/protocol";
import { SourceProvider, ok, type ConnectionStatus } from "../sessions";
import { createMockSource, project, session } from "../test/sessions";
import { connectedState } from "../test/server";
import { computerWarning } from "./computer-use";
import { MachineChoice } from "./MachineChoice";
import { setupUser } from "../test/fast-clock";
import { InUseNow } from "../settings";

afterEach(() => {
  vi.useRealTimers();
});
function show(features: string[]) {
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
