import { act, render } from "@testing-library/react";
import { vi } from "vite-plus/test";
import { SourceProvider, type SessionSource, type SourceMachine } from "../sessions";
import { createMockSource } from "../test/app";
import type { Report } from "./report";
import { UsageWorkspace } from "./UsageWorkspace";

export function summary(model: string, dollars = 1): Report {
  const totals: Report["totals"] = {
    input: 40,
    output: 10,
    cacheRead: 0,
    cacheWrite: 0,
    turns: 1,
    priced: "reported",
    reportedCostMicros: dollars * 1_000_000,
    estimatedCostMicros: 0,
    unpricedTokens: 0,
    cacheHitRate: null,
  };
  return {
    totals,
    rows: [{ ...totals, agent: "codex", model }],
    sessions: 1,
    next: null,
    pricesAsOf: null,
    overridden: 0,
  };
}

export function emptyReport(): Report {
  const report = summary("", 0);
  return {
    ...report,
    totals: { ...report.totals, turns: 0, input: 0, output: 0 },
    sessions: 0,
    rows: [],
  };
}

export const computer = () => createMockSource({ projects: [], sessions: [], settings: null });

export function together(sources: Record<string, SessionSource>) {
  const root = computer();
  const machines = Object.entries(sources).map(([name, source]): SourceMachine => ({
    id: name,
    name,
    active: true,
    kind: "ssh",
    settings: source.getState()?.settings ?? null,
    connection: source.getConnection(),
    archivedCount: null,
  }));
  let state = { ...root.getState()!, filter: null, machines };
  const source: SessionSource = {
    ...root,
    forMachine: (id) => sources[id]!,
    getState: () => state,
    subscribe: (listener) =>
      root.subscribe((change) => listener({ ...change, machines: state.machines })),
  };
  function change(machines: SourceMachine[]) {
    state = { ...state, machines };
    root.put({});
  }
  return { source, machines, change };
}

export async function pass(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

export function openUsage(source: SessionSource) {
  return render(
    <SourceProvider source={source}>
      <UsageWorkspace />
    </SourceProvider>,
  );
}
