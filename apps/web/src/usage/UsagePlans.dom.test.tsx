import { setupUser } from "../test/fast-clock";
import { connectedState } from "../test/server";
import type { AgentLimits, CustomReading } from "@whaleshark/protocol";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { writeSavedSetting } from "../saved-settings";
import { ok, type Outcome } from "../sessions";
import { deferred } from "../test/agents";
import { createMockSource, sampleSettings } from "../test/app";
import { minute } from "../test/sessions";
import { computer, openUsage, pass, summary, together } from "./test-usage";
import type { Report } from "./report";

function account(agent: string, plan: string, banked = 1): AgentLimits {
  return {
    agent,
    state: "ok",
    readAt: Date.now(),
    message: null,
    resetId: "r".repeat(32),
    spendReset: true,
    limits: {
      plan,
      banked,
      account: { key: "a".repeat(64), label: "dive@example.org" },
      windows: [],
    },
  };
}
const pending = () => deferred<Outcome<{ agents: AgentLimits[] }>>();
const button = (name: string | RegExp) => screen.getByRole("button", { name });

test("an empty plan list stays visible during an automatic refresh and on reopening", async () => {
  vi.useFakeTimers();
  writeSavedSetting("usage.figures", "Limits");
  const source = computer();
  const late = pending();
  vi.spyOn(source, "usageLimits")
    .mockResolvedValueOnce(ok({ agents: [] }))
    .mockReturnValue(late.promise);
  const first = openUsage(source);
  await pass(0);
  const message = screen.getByText("No plan limits reported");
  await pass(5 * minute);
  expect(screen.getByText("Reading plan limits…")).toBeTruthy();
  expect(screen.queryByText("No plan limits reported")).toBe(message);
  first.unmount();
  openUsage(source);
  expect(screen.queryByText("No plan limits reported")).toBeTruthy();
  await act(async () => late.resolve(ok({ agents: [account("codex", "Reef")] })));
  expect(screen.queryByText("No plan limits reported")).toBeNull();
});

test("a remembered plan appears immediately but cannot spend a reset before a new reading", async () => {
  writeSavedSetting("usage.figures", "Limits");
  const source = computer();
  const current = pending();
  const spend = vi.spyOn(source, "spendReset");
  const ask = vi
    .spyOn(source, "usageLimits")
    .mockResolvedValueOnce(ok({ agents: [account("codex", "Reef")] }))
    .mockReturnValueOnce(current.promise);
  const first = openUsage(source);
  await screen.findByRole("button", { name: "Reset" });
  first.unmount();
  openUsage(source);
  expect(ask).toHaveBeenCalledTimes(2);
  expect(ask).toHaveBeenLastCalledWith({ includeScopedCredits: true });
  const card = button(/Reef/);
  expect(card.textContent).toContain("Previous reading");
  expect(button("Reset")).toHaveProperty("disabled", true);
  fireEvent.click(button("Reset"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(spend).not.toHaveBeenCalled();
  card.focus();
  await act(async () => current.resolve(ok({ agents: [account("codex", "Coast", 2)] })));
  expect(button(/Coast/)).toBe(card);
  expect(document.activeElement).toBe(card);
  expect(screen.queryByText("Previous reading")).toBeNull();
  expect(button("Reset")).toHaveProperty("disabled", false);
  expect(button(/Coast/).textContent).toContain("2 resets");
  expect(spend).not.toHaveBeenCalled();
});

test("a late plan and a refresh keep the open account, revealed address and focus", async () => {
  writeSavedSetting("usage.figures", "Limits");
  const bay = computer(),
    coast = computer();
  const second = pending(),
    newer = pending();
  const first = account("grok", "Reef");
  const added = account("codex", "Kelp");
  vi.spyOn(bay, "usageLimits")
    .mockResolvedValueOnce(ok({ agents: [first] }))
    .mockReturnValue(newer.promise);
  vi.spyOn(coast, "usageLimits")
    .mockReturnValueOnce(second.promise)
    .mockResolvedValue(ok({ agents: [added] }));
  const { source } = together({ Bay: bay, Coast: coast });
  openUsage(source);
  const card = await screen.findByRole("button", { name: /Reef/ });
  expect(screen.getByText("Reading plan limits on Coast…")).toBeTruthy();
  const reveal = button("Reveal account");
  reveal.focus();
  fireEvent.click(reveal);
  await act(async () => second.resolve(ok({ agents: [added] })));
  expect(button(/Kelp/).getAttribute("aria-pressed")).toBe("false");
  expect(card.getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText("dive@example.org")).toBeTruthy();
  expect(document.activeElement).toBe(reveal);
  await act(async () => {
    fireEvent.click(button("Refresh usage"));
  });
  expect(screen.getByText("Reading plan limits on Bay…")).toBeTruthy();
  await act(async () => newer.resolve(ok({ agents: [account("grok", "Reef", 3)] })));
  expect(screen.queryByText(/Reading plan limits/)).toBeNull();
  expect(button(/Reef/)).toBe(card);
  expect(card.textContent).toContain("3 resets");
  expect(screen.getByText("dive@example.org")).toBeTruthy();
  expect(document.activeElement).toBe(reveal);
});

test("a refusal clears a previous plan and ignores a late limits answer", async () => {
  writeSavedSetting("usage.figures", "Limits");
  const settings = { ...sampleSettings, usageSources: { codex: true } };
  const source = createMockSource(
    { projects: [], sessions: [], settings },
    {
      usageSources: [{ agent: "codex", name: "Codex", history: false, limits: true }],
    },
  );
  const late = pending(),
    fresh = pending();
  const old = ok({ agents: [account("codex", "Old plan")] });
  vi.spyOn(source, "usageLimits")
    .mockResolvedValueOnce(old)
    .mockReturnValueOnce(late.promise)
    .mockReturnValue(fresh.promise);
  const first = openUsage(source);
  await screen.findByRole("button", { name: "Reset" });
  first.unmount();
  openUsage(source);
  expect(screen.getByText("Previous reading")).toBeTruthy();
  act(() => source.put({ settings: { ...settings, usageSources: { codex: false } } }));
  expect(screen.queryByText("Old plan")).toBeNull();
  await act(async () => late.resolve(old));
  expect(screen.queryByText("Old plan")).toBeNull();
  await act(async () => fresh.resolve(ok({ agents: [] })));
  expect(screen.getByText("No plan limits reported")).toBeTruthy();
});

test("a refusal replaces the old plan with the allowance reported by a running session", async () => {
  writeSavedSetting("usage.figures", "Limits");
  const source = computer();
  const fresh = pending();
  vi.spyOn(source, "usageLimits")
    .mockResolvedValueOnce(ok({ agents: [account("codex", "Old plan")] }))
    .mockReturnValueOnce(fresh.promise);
  const first = openUsage(source);
  await screen.findByRole("button", { name: "Reset" });
  first.unmount();
  openUsage(source);
  expect(screen.getByText("Previous reading")).toBeTruthy();
  const window = {
    id: "own",
    label: "Session",
    percentUsed: 60,
    scope: null,
    resetsAt: null,
    lengthMs: null,
  };
  const own: AgentLimits = {
    agent: "codex",
    state: "ok",
    choice: "no",
    readAt: Date.now(),
    message: null,
    spendReset: false,
    limits: { plan: null, banked: null, windows: [window] },
  };
  await act(async () => fresh.resolve(ok({ agents: [own] })));
  expect(screen.queryByText("Old plan")).toBeNull();
  expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
  expect(screen.getByText("40% left")).toBeTruthy();
});

test("refreshing during confirmation retires the old reset without spending it", async () => {
  writeSavedSetting("usage.figures", "Limits");
  const source = computer();
  const spend = vi.spyOn(source, "spendReset");
  const ask = vi
    .spyOn(source, "usageLimits")
    .mockResolvedValueOnce(ok({ agents: [account("codex", "Reef")] }))
    .mockResolvedValueOnce(ok({ agents: [account("codex", "Coast", 2)] }));
  openUsage(source);
  const refresh = button("Refresh usage");
  fireEvent.click(await screen.findByRole("button", { name: "Reset" }));
  const confirm = await screen.findByRole("button", { name: "Confirm reset" });
  fireEvent.click(refresh);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(ask).toHaveBeenLastCalledWith({ includeScopedCredits: true, refresh: true });
  expect(button(/Coast/)).toBeTruthy();
  fireEvent.click(confirm);
  expect(spend).not.toHaveBeenCalled();
});

test("a no in a limits answer retires earlier figures before the settings arrive", async () => {
  const source = computer();
  const fresh = deferred<Outcome<Report>>();
  vi.spyOn(source, "usageReport")
    .mockResolvedValueOnce(ok(summary("Before")))
    .mockReturnValueOnce(fresh.promise);
  vi.spyOn(source, "usageLimits").mockResolvedValue(
    ok({
      agents: [
        {
          agent: "codex",
          choice: "no",
          state: "missing",
          readAt: null,
          limits: null,
          message: null,
          spendReset: false,
        },
      ],
    }),
  );
  openUsage(source);
  await screen.findByText("Before");
  fireEvent.click(button("Limits"));
  await screen.findByText("No plan limits reported");
  fireEvent.click(button("Cost"));
  expect(screen.queryByText("Before")).toBeNull();
  await act(async () => fresh.resolve(ok(summary("After"))));
  expect(screen.getByText("After")).toBeTruthy();
});

function custom(): CustomReading {
  return {
    name: "Company",
    accounts: [
      {
        id: "eng",
        label: "Engineering",
        windows: [
          { id: "week", label: "Allowance", percentUsed: 34.5, resetsAt: null },
          { id: "day", label: "Daily", percentUsed: 90, resetsAt: Date.now() + 10 * minute },
        ],
      },
    ],
    readAt: Date.now() - 5 * minute,
    state: "ok",
    message: null,
  };
}

test("custom cards load independently alongside agent bars and follow the two filters", async () => {
  writeSavedSetting("usage.figures", "Limits");
  const settings = {
    ...sampleSettings,
    usageSources: { ...sampleSettings.usageSources, "sample-careful": false },
  };
  const bay = createMockSource({ projects: [], sessions: [], settings });
  const coast = createMockSource({ projects: [], sessions: [], settings });
  const held = deferred<Outcome<{ source: CustomReading | null }>>();
  vi.spyOn(bay, "customLimits").mockReturnValue(held.promise);
  vi.spyOn(coast, "customLimits").mockResolvedValue(ok({ source: custom() }));
  const { source } = together({ Bay: bay, Coast: coast });
  const user = setupUser();
  openUsage(source);
  const heading = "Company · Engineering";
  const card = (await screen.findByText(heading)).closest("article")!;
  expect(card.textContent).toContain("Coast");
  expect(card.textContent).toContain("65.5% left");
  expect(card.querySelector<HTMLElement>("[style*='width']")?.style.width).toBe("65.5%");
  expect(card.querySelector(".text-appr-badge-fg")?.textContent).toBe("10% left");
  expect(card.textContent).toContain("↻");
  expect(await screen.findAllByRole("button", { name: /57.5% left/ })).toHaveLength(2);
  expect(screen.getByText("Reading plan limits on Bay…")).toBeTruthy();
  await act(async () => held.resolve(ok({ source: custom() })));
  expect(screen.queryByText(/Reading plan limits/)).toBeNull();
  expect(screen.getAllByText(heading)).toHaveLength(2);
  await user.click(screen.getByRole("combobox", { name: "Usage connection" }));
  await user.click(await screen.findByRole("option", { name: "Bay" }));
  expect(screen.getByText(heading).closest("article")?.textContent).toContain("Bay");
  await user.click(screen.getByRole("combobox", { name: "Usage agent" }));
  await user.click(await screen.findByRole("option", { name: "Codex" }));
  expect(screen.queryByText(heading)).toBeNull();
});

test("custom figures alone survive refresh and a failed reading until recovery", async () => {
  writeSavedSetting("usage.figures", "Limits");
  const source = computer();
  vi.spyOn(source, "usageLimits").mockResolvedValue(ok({ agents: [] }));
  const held = deferred<Outcome<{ source: CustomReading | null }>>();
  const data = custom();
  const read = vi
    .spyOn(source, "customLimits")
    .mockResolvedValueOnce(ok({ source: data }))
    .mockReturnValueOnce(held.promise)
    .mockResolvedValue(ok({ source: data }));
  openUsage(source);
  await screen.findByText("65.5% left");
  fireEvent.click(button("Refresh usage"));
  expect(read).toHaveBeenLastCalledWith({ refresh: true });
  expect(screen.getByText("65.5% left")).toBeTruthy();
  const stale = { ...data, state: "failed" as const, message: "Outage." };
  await act(async () => held.resolve(ok({ source: stale })));
  expect(screen.getByRole("alert").textContent).toMatch(/Outage.*Last read .* ago/);
  expect(screen.queryByText("No plan limits reported")).toBeNull();
  fireEvent.click(button("Refresh usage"));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  read.mockResolvedValue(ok({ source: { ...stale, accounts: [], readAt: null } }));
  fireEvent.click(button("Refresh usage"));
  expect((await screen.findByRole("alert")).textContent).toContain("Outage.");
  expect(screen.queryByText("65.5% left")).toBeNull();
  expect(screen.queryByText("No plan limits reported")).toBeNull();
});

test("an older server only receives the built-in limits call", async () => {
  writeSavedSetting("usage.figures", "Limits");
  const source = computer();
  vi.spyOn(source, "getConnection").mockReturnValue({
    source: "server",
    state: connectedState(1),
    live: true,
    tooOld: false,
    machine: "Office",
  });
  const read = vi.spyOn(source, "customLimits");
  const builtIn = vi.spyOn(source, "usageLimits");
  openUsage(source);
  await waitFor(() => expect(builtIn).toHaveBeenCalled());
  expect(read).not.toHaveBeenCalled();
});
