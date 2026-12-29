import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { SourceProvider } from "../sessions";
import { friendsSource, missionId } from "../test/missions";
import { group, idOf, openProject, row } from "../test/project-threads";
import { minute, needing, session, T0, useFakeClock } from "../test/sessions";
import { threadBoard } from "./thread-board";
import { useMission, useMissions } from "./use";

test("a thread that changes draws neither the projects nor a project again", async () => {
  const source = friendsSource();
  const drawn = vi.fn();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SourceProvider source={source}>{children}</SourceProvider>
  );
  const { result } = renderHook(
    () => {
      drawn();
      return { all: useMissions(), one: useMission(missionId) };
    },
    { wrapper },
  );
  await act(async () => {});
  expect(result.current.all.active).toHaveLength(1);
  expect(result.current.one?.detail).toBeDefined();
  drawn.mockClear();
  const store = source.missions!;
  const thread = { mission: missionId, title: "Pairing", state: "idle", since: 1 };
  act(() => store.apply([{ kind: "mission-thread", id: "t", seq: 1000, data: thread } as never]));
  expect(store.snapshot().threads.size).toBe(1);
  expect(drawn).not.toHaveBeenCalled();
  await act(async () => {
    await store.call("missions.archive", { id: missionId, archived: true });
  });
  expect(drawn).toHaveBeenCalled();
});

test("a thread is at work from its start until its session begins", async () => {
  const source = friendsSource();
  const store = source.missions!;
  onTestFinished(store.follow(missionId));
  await vi.waitFor(() => expect(store.known(missionId)).toBeDefined());
  const machine = source.getState()!.projects[0]!.machine;
  const board = threadBoard(source, machine, missionId);
  const { id, title } = board.threads().find((thread) => thread.state === "suggested")!;
  const { session } = board.threads().find((thread) => thread.state === "idle")!;
  const heard = vi.fn();
  onTestFinished(board.subscribe(heard));
  let seq = 1000;
  const says = (state: string, session: string | null) => {
    const data = { mission: missionId, title, state, session, since: 1, about: "", createdAt: 1 };
    store.apply([{ kind: "mission-thread", id, seq: ++seq, data } as never]);
  };
  says("working", null);
  expect(heard).toHaveBeenCalledOnce();
  expect(board.thread(id)).toMatchObject({ state: "working", session: null });
  says("working", session);
  expect(board.thread(id)).toMatchObject({ state: "working", session });
  says("suggested", null);
  expect(board.thread(id)).toMatchObject({ state: "suggested", session: null });
});

test("a restarting thread waits while a linked session asks and goes back to work", async () => {
  useFakeClock();
  const { source, put } = await openProject({ source: friendsSource() });
  const label = () => row("laptop").getAttribute("aria-label");
  put("laptop", {
    state: "error",
    line: { kind: "answer", text: "No room left" },
    lastActivity: T0 - 12 * minute,
  });
  expect(label()).toBe("Laptop between two networks, Failed, waiting on you, No room left, 12m");
  const store = source.missions!;
  const id = idOf("laptop");
  const data = {
    mission: missionId,
    title: "Network checks",
    state: "working",
    session: "laptop",
    since: T0 - 8 * minute,
    about: "",
    createdAt: T0 - 30 * minute,
    origin: "coordinator",
    resolvedAt: null,
    resolvedBy: null,
  };
  act(() => store.apply([{ kind: "mission-thread", id, seq: 1000, data }]));
  expect(label()).toBe("Network checks, Working, Getting started, 8m");
  const away = { machine: "far", startedOn: "local", startedBy: "laptop" };
  const request = needing("run", "approval", T0 - 2 * minute, away);
  act(() => source.put({ sessions: [request] }));
  expect(group("Waiting on you")).toContain("laptop");
  expect(label()).toBe("Network checks, Waiting on you, Approval, 2m");
  act(() => source.put({ sessions: [session("run", away)] }));
  expect(group("Working")).toContain("laptop");
  expect(label()).toBe("Network checks, Working, Getting started, 8m");
  put("laptop", { state: "working", line: { kind: "step", text: "Testing" } });
  expect(label()).toBe("Network checks, Working, Testing, 8m");
});
