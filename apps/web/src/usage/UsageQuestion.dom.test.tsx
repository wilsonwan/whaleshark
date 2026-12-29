import { act, screen, waitFor, within } from "@testing-library/react";
import type { UsageSource } from "@whaleshark/protocol";
import { expect, test, vi, type MockInstance } from "vite-plus/test";
import { failed, ok, type SessionSource, type SettingsChange } from "../sessions";
import { createMockSource, createWorkspace, renderApp, sampleSettings } from "../test/app";
import { deferred } from "../test/agents";
import { project, session } from "../test/sessions";
import { connectionId } from "./usage";

const heading = "Which agents may Usage read?";
const agent = (id: string, name: string, has: Partial<UsageSource> = {}): UsageSource => ({
  agent: id,
  name,
  history: true,
  limits: true,
  ...has,
});
const claude = agent("claudecode", "Claude Code");
const codex = agent("codex", "Codex", { limits: false });
const pi = agent("pi", "Pi", { history: false });

type Answers = Record<string, boolean>;

function open(answers: Answers | undefined, sources: UsageSource[] = [claude, codex]) {
  const { usageSources: _, ...older } = sampleSettings;
  const source = createMockSource(
    {
      projects: [project("p")],
      sessions: [session("s")],
      settings: answers ? { ...older, usageSources: answers } : older,
    },
    { usageSources: sources },
  );
  const asked = vi.spyOn(source, "usageSources");
  const update = vi.spyOn(source, "updateSettings");
  const report = vi.spyOn(source, "usageReport");
  const limits = vi.spyOn(source, "usageLimits");
  return { source, asked, update, report, limits };
}

async function show(source: ReturnType<typeof open>["source"]) {
  const { user } = renderApp({ source });
  const press = async (name: string) => user.click(await screen.findByRole("button", { name }));
  await press("Usage");
  return { user, press };
}

const card = () => within(screen.getByRole("region", { name: heading }));
const noCard = () =>
  waitFor(() => expect(screen.queryByRole("region", { name: heading })).toBeNull());
const saved = (given: Answers, all = given) => ({
  usageSources: all,
  changed: { usageSources: Object.keys(given) },
});

test("the question stands beside the numbers for each of the figures, and switching sends nothing", async () => {
  const { source, update } = open({});
  const { user, press } = await show(source);
  await screen.findByRole("heading", { name: "Breakdown" });
  const switches = card().getAllByRole("switch");
  expect(switches.map((item) => item.getAttribute("aria-checked"))).toEqual(["true", "true"]);
  expect(card().getByText("Saved conversations and plan limits")).toBeTruthy();
  expect(card().getByText("Saved conversations")).toBeTruthy();
  expect(document.activeElement?.closest("section")).not.toBe(
    screen.getByRole("region", { name: heading }),
  );
  await user.click(card().getByRole("switch", { name: "Codex" }));
  await press("Tokens");
  await screen.findByRole("article", { name: "Totals" });
  expect(card().getByRole("switch", { name: "Codex" }).getAttribute("aria-checked")).toBe("false");
  await press("Limits");
  await screen.findAllByText("Sample plan");
  expect(card().getAllByRole("switch")).toHaveLength(2);
  expect(update).not.toHaveBeenCalled();

  await user.click(card().getByRole("button", { name: "Allow" }));
  await noCard();
  expect(update.mock.calls).toEqual([[saved({ claudecode: true, codex: false })]]);
});

test("Tab goes through the switches, then Don’t allow, then Allow, and the focus goes to the figures after the answer", async () => {
  const { source, update, report } = open({ pi: true });
  const { user } = await show(source);
  await screen.findByRole("heading", { name: "Breakdown" });
  const reads = report.mock.calls.length;
  act(() => card().getAllByRole("switch")[0]!.focus());
  const passed = [document.activeElement];
  for (let i = 0; i < 3; i++) {
    await user.tab();
    passed.push(document.activeElement);
  }
  expect(passed).toEqual([...card().getAllByRole("switch"), ...card().getAllByRole("button")]);
  expect(
    card()
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Don’t allow", "Allow"]);
  await user.tab({ shift: true });
  await user.keyboard("{Enter}");
  await noCard();
  const no = { claudecode: false, codex: false };
  expect(update.mock.calls).toEqual([[saved(no, { pi: true, ...no })]]);
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cost" }));
  expect(screen.getByText("Your choice was saved.").getAttribute("role")).toBe("status");
  await waitFor(() => expect(report.mock.calls.length).toBeGreaterThan(reads));
});

test("without numbers the question stands in place of the words that there are none", async () => {
  const { source, report, limits } = open({});
  const empty = ok({
    totals: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      turns: 0,
      reportedCostMicros: 0,
      estimatedCostMicros: 0,
      unpricedTokens: 0,
      cacheSavingsMicros: 0,
      cacheHitRate: null,
      priced: "unpriced" as const,
    },
    rows: [],
    next: null,
    pricesAsOf: "2026-12-01",
    overridden: 0,
  });
  report.mockResolvedValue(empty);
  limits.mockResolvedValue(ok({ agents: [] }));
  const { press } = await show(source);
  await screen.findByRole("region", { name: heading });
  await waitFor(() => expect(screen.queryByText("Reading usage…")).toBeNull());
  expect(screen.queryByText("No usage in this period")).toBeNull();
  await press("Limits");
  await waitFor(() => expect(screen.queryByText("Reading plan limits…")).toBeNull());
  expect(screen.queryByText("No plan limits reported")).toBeNull();
  await press("Don’t allow");
  expect(await screen.findByText("No plan limits reported")).toBeTruthy();
  expect(screen.getByText(/^Only sessions in Whaleshark count\./)).toBeTruthy();
  await press("Cost");
  expect(await screen.findByText("No usage in this period")).toBeTruthy();
});

test("a server that is too old is asked for nothing", async () => {
  const { source, asked } = open(undefined);
  await show(source);
  await screen.findByRole("heading", { name: "Breakdown" });
  expect(screen.queryByRole("region", { name: heading })).toBeNull();
  expect(screen.queryByText(/outside Whaleshark/)).toBeNull();
  expect(asked).not.toHaveBeenCalled();
});

test("an answer from another device takes its row away and leaves the switches that were moved", async () => {
  const { source } = open({}, [claude, codex, pi]);
  const { user } = await show(source);
  await screen.findByRole("heading", { name: "Breakdown" });
  expect(card().getByText("Plan limits")).toBeTruthy();
  await user.click(card().getByRole("switch", { name: "Pi" }));
  await act(async () => void source.updateSettings({ usageSources: { codex: true } }));
  expect(card().getAllByRole("switch")).toHaveLength(2);
  expect(card().getByRole("switch", { name: "Pi" }).getAttribute("aria-checked")).toBe("false");
  await act(
    async () =>
      void source.updateSettings({ usageSources: { codex: true, claudecode: true, pi: false } }),
  );
  await noCard();
  expect(
    screen.getByText("Also read outside Whaleshark: Claude Code and Codex. Not read: Pi."),
  ).toBeTruthy();
});

test("an agent that is there later is asked about alone, with the numbers still on the page", async () => {
  const { source, asked, update } = open({ claudecode: true }, [claude]);
  const { press } = await show(source);
  await screen.findByRole("heading", { name: "Breakdown" });
  expect(screen.queryByRole("region", { name: heading })).toBeNull();
  asked.mockResolvedValue(ok([claude, codex]));
  await press("Refresh usage");
  await screen.findByRole("region", { name: heading });
  expect(card().getAllByRole("switch")).toHaveLength(1);
  expect(screen.getByRole("heading", { name: "Breakdown" })).toBeTruthy();
  await press("Allow");
  await noCard();
  expect(update.mock.calls).toEqual([[saved({ codex: true }, { claudecode: true, codex: true })]]);
});

test("the numbers wait for the question, but not longer than half a second", async () => {
  const { source, asked } = open({});
  const answer = deferred<Awaited<ReturnType<typeof source.usageSources>>>();
  asked.mockReturnValue(answer.promise);
  await show(source);
  expect(screen.queryByRole("heading", { name: "Breakdown" })).toBeNull();
  await screen.findByRole("heading", { name: "Breakdown" });
  expect(screen.queryByRole("region", { name: heading })).toBeNull();
  await act(async () => answer.resolve(ok([claude])));
  expect(card().getAllByRole("switch")).toHaveLength(1);
});

test("the line names what is read, Change saves each switch at once, and a filter speaks of its agent", async () => {
  const { source, update, report } = open({ claudecode: true, codex: false });
  const { user, press } = await show(source);
  const line = () => screen.getByText(/outside Whaleshark/).textContent;
  await screen.findByText("Also read outside Whaleshark: Claude Code. Not read: Codex.");
  const choose = async (name: string) => {
    await user.click(screen.getByRole("combobox", { name: "Usage agent" }));
    await user.click(await screen.findByRole("option", { name }));
  };
  await choose("Codex");
  expect(line()).toBe("Codex is not read outside Whaleshark. Its sessions in Whaleshark count.");
  await choose("Claude Code");
  expect(line()).toBe("Also read outside Whaleshark: Claude Code.");
  await choose("All agents");
  await press("Limits");
  expect(line()).toBe("Also read outside Whaleshark: Claude Code. Not read: Codex.");
  await press("Tokens");
  await screen.findByRole("article", { name: "Totals" });
  const reads = report.mock.calls.length;
  await press("Change what is read outside Whaleshark");
  const dialog = within(await screen.findByRole("dialog", { name: "Usage outside Whaleshark" }));
  expect(dialog.getAllByRole("switch")).toHaveLength(2);
  await user.click(dialog.getByRole("switch", { name: "Codex" }));
  expect(update.mock.calls).toEqual([[saved({ codex: true }, { claudecode: true, codex: true })]]);
  await waitFor(() => expect(report.mock.calls.length).toBeGreaterThan(reads));
  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(screen.getByText("Also read outside Whaleshark: Claude Code and Codex.")).toBeTruthy(),
  );
});

const local = "local";
const remote = "000000000001";

async function severalComputers(answers: Record<string, Answers | undefined>) {
  const workspace = createWorkspace({});
  const { user } = renderApp({ workspace });
  await waitFor(() => {
    const rows = workspace.source.getState()?.machines ?? [];
    expect(rows.filter((row) => connectionId(row.connection) !== undefined)).toHaveLength(2);
  });
  const updates: Record<string, MockInstance<SessionSource["updateSettings"]>> = {};
  for (const [id, usageSources] of Object.entries(answers)) {
    const source = workspace.source.forMachine!(id);
    vi.spyOn(source, "usageSources").mockResolvedValue(ok([claude, codex]));
    await act(async () => void source.updateSettings({ usageSources } as SettingsChange));
    updates[id] = vi.spyOn(source, "updateSettings");
  }
  await user.click(await screen.findByRole("button", { name: "Usage" }));
  await screen.findByRole("heading", { name: "Breakdown" });
  return { user, workspace, updates };
}

test("each computer gets the answer for the agents that wait there, and the line names those computers", async () => {
  const { user, updates } = await severalComputers({ [local]: { claudecode: true }, [remote]: {} });
  await screen.findByRole("region", { name: heading });
  expect(card().getAllByRole("switch")).toHaveLength(2);
  expect(card().getByText("Saved conversations and plan limits · build-linux")).toBeTruthy();
  expect(card().getByText("Saved conversations · workstation and build-linux")).toBeTruthy();
  await user.click(card().getByRole("switch", { name: "Claude Code" }));
  await user.click(card().getByRole("button", { name: "Allow" }));
  await noCard();
  expect(updates[local]!.mock.calls).toEqual([
    [saved({ codex: true }, { claudecode: true, codex: true })],
  ]);
  expect(updates[remote]!.mock.calls).toEqual([[saved({ claudecode: false, codex: true })]]);
  expect(
    screen.getByText(
      "Also read outside Whaleshark: Claude Code on workstation and Codex. Not read: Claude Code on build-linux.",
    ),
  ).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Change what is read outside Whaleshark" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Usage outside Whaleshark" }));
  await user.click(
    within(dialog.getByRole("region", { name: "build-linux" })).getByRole("switch", {
      name: "Claude Code",
    }),
  );
  expect(updates[remote]).toHaveBeenLastCalledWith(
    saved({ claudecode: true }, { claudecode: true, codex: true }),
  );
  expect(updates[local]).toHaveBeenCalledTimes(1);
});

test("the question stays with the agents of a computer that did not take it, and says why", async () => {
  const { user, updates } = await severalComputers({ [local]: {}, [remote]: {} });
  await screen.findByRole("region", { name: heading });
  updates[remote]!.mockResolvedValueOnce(failed("The disk is full."));
  await user.click(card().getByRole("switch", { name: "Codex" }));
  await user.click(card().getByRole("button", { name: "Allow" }));
  expect((await card().findByRole("alert")).textContent).toBe("build-linux · The disk is full.");
  expect(card().getByText("Saved conversations · build-linux")).toBeTruthy();
  expect(card().getByRole("switch", { name: "Codex" }).getAttribute("aria-checked")).toBe("false");
  await user.click(card().getByRole("button", { name: "Allow" }));
  await noCard();
  expect(updates[local]).toHaveBeenCalledTimes(1);
  expect(updates[remote]).toHaveBeenCalledTimes(2);
});

test("the question speaks only about computers that can ask", async () => {
  const { user, updates } = await severalComputers({ [local]: undefined, [remote]: {} });
  await screen.findByRole("region", { name: heading });
  expect(card().getByText("Saved conversations · build-linux")).toBeTruthy();
  await user.click(card().getByRole("button", { name: "Allow" }));
  await noCard();
  expect(updates[local]).not.toHaveBeenCalled();
  expect(updates[remote]).toHaveBeenCalledTimes(1);
});
