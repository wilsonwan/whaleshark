import { act, waitFor } from "@testing-library/react";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { readDesktop } from "../desktop";
import { createMachinesStore } from "../machines";
import { renderApp, showView } from "../test/app";
import { machinesConnected } from "../test/connections";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { friends, missionId } from "../test/missions";
import { project } from "../test/sessions";
import { mergedSource } from "./merged-source";
import { createMockSource } from "./mock";

test("the desktop is asked for a visual of the computer that has the project", async () => {
  const { sample, mission } = friends();
  const chart = {
    kind: "page" as const,
    id: "a",
    page: "a",
    title: "Chart",
    size: 6,
    time: 1700000000000,
    removed: false,
  };
  const there = createMockSource(
    { ...sample, timelines: { chat: [chart] } },
    { missions: [mission] },
  );
  const machines = fakeMachines([localSummary(), sshSummary(forgeId, "Forge")]);
  const store = createMachinesStore(machines.part);
  const source = mergedSource(store, (one) =>
    one.id === forgeId ? there : createMockSource({ projects: [project("p1")], sessions: [] }),
  );
  const stop = store.start();
  onTestFinished(() => {
    stop();
    source.close();
  });
  const open = vi.fn<(key: object) => void>();
  const pages = {
    open,
    close: vi.fn(),
    whole: vi.fn(),
    style: vi.fn(),
    shortcuts: vi.fn(),
    capture: vi.fn(),
    element: vi.fn(),
    onChange: () => () => {},
  };
  renderApp({ source: source.root, desktop: readDesktop({ pages }) });
  await machinesConnected(source.root, 2);
  act(() => showView({ kind: "mission", id: missionId, machine: forgeId }));
  await waitFor(() => expect(open).toHaveBeenCalled());
  expect(open.mock.calls[0]![0]).toMatchObject({ machine: forgeId, session: "chat", page: "a" });
});
