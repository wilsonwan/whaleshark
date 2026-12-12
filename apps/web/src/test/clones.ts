import type { Clone } from "../sessions/clones";
import type { FakeServer } from "./server";

export const input = { url: "git@host:team/repo.git", parent: "/home/u", name: "repo" };

export function running(index = 1): Extract<Clone, { state: "running" }> {
  return {
    ...input,
    id: `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    phase: "connecting",
    percent: null,
    received: null,
    startedAt: index,
    state: "running",
    endedAt: null,
    project: null,
    message: null,
    code: null,
  };
}

export const done = { ...running(), state: "done", project: "p1", endedAt: 20 } as const;

export function refused(index = 1): Extract<Clone, { state: "failed" }> {
  return {
    ...running(index),
    state: "failed",
    endedAt: 30 + index,
    code: "git_failed",
    message: "Git could not finish.",
  };
}

export function changed(fake: FakeServer, clones: Clone[], connection = 1) {
  fake.emit({ kind: "event", name: "clones.changed", connection, data: { clones } });
}
