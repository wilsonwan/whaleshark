import { act, fireEvent, screen } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { ok, type Outcome } from "../sessions";
import { createMockSource, sampleSettings } from "../test/app";
import { deferred } from "../test/agents";
import { computer, openUsage, summary, together } from "./test-usage";
import { machineOf, usageBudget, usageMemory, type Period } from "./usage-memory";
import type { Report } from "./report";

const week = (agent: string): Period => ({ days: 7, agent, by: "model" });

test("a different order of the same agent choices keeps the remembered figures", () => {
  const source = computer();
  const memory = usageMemory(source);
  const target = () => machineOf(source, "local", "Bay")!;
  const answer = { report: summary("Reef"), dates: [0] };
  source.put({ settings: { ...sampleSettings, usageSources: { pi: false, codex: true } } });
  memory.keep(target(), week(""), answer);
  source.put({ settings: { ...sampleSettings, usageSources: { codex: true, pi: false } } });
  expect(memory.read(target(), week(""))).toBe(answer);
  source.put({ settings: { ...sampleSettings, usageSources: { codex: false, pi: false } } });
  expect(memory.read(target(), week(""))).toBeUndefined();
});

test("reports and plan limits share a bounded set of recently used answers", () => {
  const source = computer();
  const memory = usageMemory(source);
  const target = machineOf(source, "local", "Bay")!;
  const answer = { report: summary("Reef"), dates: [0] };
  for (let i = 0; i < usageBudget.answers; i++) memory.keep(target, week(String(i)), answer);
  expect(memory.read(target, week("0"))).toBe(answer);
  memory.keep(target, null, { agents: [] });
  expect(memory.read(target, week("1"))).toBeUndefined();
  expect(memory.read(target, week("0"))).toBe(answer);
  expect(memory.read(target, null)).toEqual({ agents: [] });
  memory.forget("local");
  expect(memory.read(target, week("0"))).toBeUndefined();
  expect(memory.read(target, null)).toBeUndefined();
});

test("reading ahead cannot displace a period that someone opened", () => {
  const source = computer();
  const memory = usageMemory(source);
  const target = machineOf(source, "local", "Bay")!;
  const answer = { report: summary("Reef"), dates: [0] };
  memory.keep(target, week("1"), answer, true);
  expect(memory.read(target, week("1"))).toBe(answer);
  for (let i = 2; i <= usageBudget.answers; i++) memory.keep(target, week(String(i)), answer);
  memory.keep(target, week("ahead"), answer, true);
  expect(memory.read(target, week("ahead"))).toBeUndefined();
  expect(memory.read(target, week("1"))).toBe(answer);
});

test("a new price table retires reports from the old one, even with unchanged settings", () => {
  const source = computer();
  const memory = usageMemory(source);
  const target = machineOf(source, "local", "Bay")!;
  const dated = (date: string) => ({
    report: { ...summary("Reef"), pricesAsOf: date },
    dates: [0],
  });
  memory.keep(target, week(""), dated("2026-01-01"));
  memory.keep(target, week("codex"), dated("2026-01-02"));
  expect(memory.read(target, week(""))).toBeUndefined();
  expect(memory.read(target, week("codex"))).toEqual(dated("2026-01-02"));
});

test("the character budget also evicts old reports and never keeps a single oversized answer", () => {
  const source = computer();
  const memory = usageMemory(source);
  const target = machineOf(source, "local", "Bay")!;
  const large = summary("Reef");
  const row = { ...large.totals, agent: "codex", model: "a".repeat(100) };
  large.rows = Array(2000).fill(row);
  const answer = { report: large, dates: [0] };
  const count = Math.ceil(usageBudget.characters / JSON.stringify(answer).length);
  expect(count).toBeLessThan(usageBudget.answers);
  for (let i = 0; i < count; i++) memory.keep(target, week(String(i)), answer);
  expect(memory.read(target, week("0"))).toBeUndefined();
  expect(memory.read(target, week("1"))).toBe(answer);
  const huge = { ...large, rows: Array(2000 * count).fill(row) };
  memory.keep(target, week("1"), { report: huge, dates: [0] });
  expect(memory.read(target, week("1"))).toBeUndefined();
  expect(memory.read(target, week("2"))).toBe(answer);
});

test("a no while the page is closed forgets every period even after a later yes", async () => {
  const allowed = { ...sampleSettings, usageSources: { codex: true } };
  const source = createMockSource(
    { projects: [], sessions: [], settings: allowed },
    { usageSources: [] },
  );
  const next = deferred<Outcome<Report>>();
  vi.spyOn(source, "usageReport")
    .mockResolvedValueOnce(ok(summary("Old week")))
    .mockResolvedValueOnce(ok(summary("Old month")))
    .mockReturnValue(next.promise);
  const first = openUsage(source);
  await screen.findByText("Old week");
  fireEvent.click(screen.getByText("30d"));
  await screen.findByText("Old month");
  first.unmount();
  source.put({ settings: { ...allowed, usageSources: { codex: false } } });
  source.put({ settings: allowed });
  openUsage(source);
  expect(screen.queryByText("Old week")).toBeNull();
  fireEvent.click(screen.getByText("30d"));
  expect(screen.queryByText("Old month")).toBeNull();
  await act(async () => next.resolve(ok(summary("New month"))));
  expect(screen.getByText("New month")).toBeTruthy();
});

test("removing a computer while away forgets only that computer", async () => {
  const one = computer(),
    two = computer();
  const next = deferred<Outcome<Report>>();
  vi.spyOn(one, "usageReport")
    .mockResolvedValueOnce(ok(summary("Reef")))
    .mockReturnValue(next.promise);
  vi.spyOn(two, "usageReport")
    .mockResolvedValueOnce(ok(summary("Kelp")))
    .mockReturnValue(next.promise);
  const { source, machines, change } = together({ Bay: one, Coast: two });
  const first = openUsage(source);
  await screen.findByText("Reef");
  await screen.findByText("Kelp");
  first.unmount();
  change([machines[0]!]);
  change(machines);
  openUsage(source);
  expect(screen.getByText("Reef")).toBeTruthy();
  expect(screen.queryByText("Kelp")).toBeNull();
  await act(async () => next.resolve(ok(summary("Fresh"))));
  expect(screen.getByText("Fresh")).toBeTruthy();
});
