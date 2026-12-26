import { expect, test } from "vite-plus/test";
import { sessionSearchFeature } from "@whaleshark/protocol";
import { project, session, sourceOf } from "../test/sessions";
import { connectedState } from "../test/server";
import { archiveHits } from "./archived";
import { matchingSessions } from "./search";

test("search follows the computer of each row and keeps old servers on title and folder search", () => {
  const local = session("same", {
    title: "Cache notes",
    worktree: { branch: "fix/legacy", state: "ready" },
    lastActivity: 10,
  });
  const remote = session("remote", {
    machine: "studio",
    project: "p2",
    search: { branch: "fix/cache", links: [{ number: 142, title: "Refresh tokens" }] },
    lastActivity: 1,
  });
  const state = sourceOf(
    [project("p1", "Harbor"), project("p2", "Trail")],
    [local, remote],
  ).getState()!;
  const machine = state.machines[0]!;
  const machines = ["local", "studio"].map((id, i) => ({
    ...machine,
    id,
    connection: {
      source: "server" as const,
      state: connectedState(1, "1", i ? [sessionSearchFeature] : [], id),
      live: true,
      tooOld: false,
      machine: id,
    },
  }));
  const find = (query: string) =>
    matchingSessions({ ...state, machines }, query, 0).map((hit) => [hit.session.id, hit.reason]);
  expect(find("cache")).toEqual([
    ["same", undefined],
    ["remote", "fix/cache"],
  ]);
  expect(find("legacy")).toEqual([]);
  expect(find("harb")).toEqual([["same", "Harbor"]]);
  expect(find("tokens")).toEqual([["remote", "#142 Refresh tokens"]]);
  expect(find("14")).toEqual([]);
  expect(find(" ")).toEqual([]);
});

test("exact matches survive the archive limit ahead of newer titles", () => {
  const rows = Array.from({ length: 11 }, (_, i) =>
    session(String(i), { title: "Notes for 142", archivedAt: 20 - i }),
  );
  const exact = session("old", {
    archivedAt: 1,
    search: { links: [{ number: 142, title: "Cleanup" }] },
  });
  expect(archiveHits([...rows, exact], "142")).toEqual([exact, ...rows.slice(0, 9)]);
});
