import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, test, vi } from "vite-plus/test";
import { SourceProvider } from "../sessions";
import { friendsSource, missionId } from "../test/missions";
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
