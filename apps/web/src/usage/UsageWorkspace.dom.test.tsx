import { connectionId } from "./usage";
import { createWorkspace } from "../machines/workspace";
import { Bar } from "./Bar";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { showView } from "../history/history";
import { listAgents } from "../new-session/agents";
import { agentWith, deferred } from "../test/agents";
import { duration, resetTime } from "./LimitStop";
import { createMockSource, sampleAgents } from "../sessions/mock";
import { renderApp } from "../test/app";
import { project, session, T0, useFakeClock, hour, day } from "../test/sessions";
import { failed, ok } from "../sessions";
import { restoreRealTimers } from "../test/timers";

test("a partially used allowance has its own track colour", () => {
  const { container } = render(<Bar agent="codex" share={0.5} />);
  expect(container.querySelector<HTMLElement>(".bg-bar-track > span")?.style.width).toBe("50%");
});

test("Usage hides the account until requested, requires reset confirmation, separates history from limits and totals the cost", async () => {
  const source = createMockSource({ projects: [project("p")], sessions: [session("s")] });
  const spend = vi.spyOn(source, "spendReset");
  const report = vi.spyOn(source, "usageReport");
  vi.spyOn(source, "usageLimits").mockResolvedValue(
    ok({
      agents: [
        {
          agent: "codex",
          state: "ok",
          limits: {
            plan: "Plus",
            banked: 1,
            account: { key: "a".repeat(64), label: "me@example.org" },
            windows: [],
          },
          readAt: Date.now(),
          message: null,
          spendReset: true,
        },
      ],
    }),
  );
  const { user } = renderApp({ source });
  const click = async (name: string) => user.click(await screen.findByRole("button", { name }));
  await click("Usage");
  await click("Limits");
  await click("Reset");
  expect(await screen.findByRole("button", { name: "Confirm reset" })).toBeTruthy();
  await click("Cancel");
  expect(spend).not.toHaveBeenCalled();
  expect(screen.queryByText("me@example.org")).toBeNull();
  await click("Reveal account");
  expect(screen.getByText("me@example.org")).toBeTruthy();
  await click("Hide account");
  expect(screen.getByText("me@example.org").className).toContain("blur-xs");
  await waitFor(() => expect(screen.queryByText("me@example.org")).toBeNull());
  expect(screen.getByText("xx@xxxxxxx.xxx").className).toContain("blur-xs");
  await click("Reveal account");
  expect(screen.getByText("me@example.org").className).not.toContain("blur-xs");
  await click("Tokens");
  await click("90d");
  expect(screen.queryByText("Reset credits")).toBeNull();
  expect(report.mock.calls.at(-1)?.[0].buckets).toHaveLength(90);
  expect(await screen.findByText("Token mix")).toBeTruthy();
  expect(report.mock.calls.at(-1)?.[0].scope).toBe("all");
  expect(screen.queryByLabelText("Usage scope")).toBeNull();
  await click("Cost");
  expect(screen.queryByLabelText("Usage scope")).toBeNull();
  const totals = await screen.findByRole("article", { name: "Totals" });
  expect(screen.getByText("1 session")).toBeTruthy();
  expect(screen.queryByText(/unpriced tokens/)).toBeNull();
  expect([...totals.children].map((item) => item.firstElementChild?.textContent)).toEqual([
    "Cache savings",
    "Output",
    "Uncached input",
    "Cached input",
    "Total tokens processed",
  ]);
  expect(totals.previousElementSibling?.querySelector("svg[role=img]")).toBeTruthy();
  await click("Limits");
  expect(screen.queryByLabelText("Usage scope")).toBeNull();
  expect(screen.queryByText("me@example.org")).toBeNull();
});

test("the same signed-in plan on two connected machines renders one card and one credit", async () => {
  const workspace = createWorkspace({});
  const { user } = renderApp({ workspace });
  await waitFor(() =>
    expect(
      workspace.source
        .getState()
        ?.machines.filter((row) => row.active && connectionId(row.connection) !== undefined),
    ).toHaveLength(2),
  );
  for (const machine of workspace.source
    .getState()!
    .machines.filter((row) => row.active && connectionId(row.connection) !== undefined)) {
    const source = workspace.source.forMachine!(machine.id);
    vi.spyOn(source, "usageLimits").mockResolvedValue(
      ok({
        agents: [
          {
            agent: "codex",
            state: "ok",
            limits: { plan: "Plus", banked: 1, account: { key: "a".repeat(64) }, windows: [] },
            readAt: Date.now(),
            message: null,
            spendReset: true,
          },
        ],
      }),
    );
  }
  await user.click(screen.getByRole("button", { name: "Usage" }));
  await user.click(screen.getByRole("button", { name: "Limits" }));
  expect(
    await screen.findByRole("button", { name: /Codex.*workstation.*build-linux.*1 reset/ }),
  ).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "Reset" })).toHaveLength(1);
});

test("the breakdown names a model and a project once for all computers, with the most first", async () => {
  const { user } = renderApp({ workspace: createWorkspace({}) });
  const click = async (name: string) => user.click(await screen.findByRole("button", { name }));
  const names = () =>
    [
      ...screen
        .getByRole("heading", { name: "Breakdown" })
        .closest("article")!
        .querySelectorAll("[title]"),
    ].map((name) => name.textContent);
  await click("Usage");
  await screen.findByRole("heading", { name: "Breakdown" });
  expect(names()).toEqual(["Atlas", "Reef", "Deep"]);
  await user.click(screen.getByRole("combobox", { name: "Breakdown" }));
  await user.click(await screen.findByRole("option", { name: "Folder" }));
  await waitFor(() => expect(names()).toEqual(["api-gateway", "whaleshark"]));
  await click("Limits");
  await click("Cost");
  await screen.findByRole("heading", { name: "Breakdown" });
  expect(names()).toEqual(["api-gateway", "whaleshark"]);
});

test("Usage names the computers it could not ask, and does not say that they used nothing", async () => {
  const { user } = renderApp({ workspace: createWorkspace({}) });
  await user.click(await screen.findByRole("button", { name: "Usage" }));
  await screen.findByRole("heading", { name: "Breakdown" });
  expect(screen.getByText("Without vps-eu, which is not connected.")).toBeTruthy();
  await user.click(screen.getByRole("combobox", { name: "Usage connection" }));
  await user.click(await screen.findByRole("option", { name: "vps-eu" }));
  await waitFor(() => expect(screen.queryByRole("heading", { name: "Breakdown" })).toBeNull());
  await waitFor(() => expect(screen.queryByText("Reading usage…")).toBeNull());
  expect(screen.getByText("Without vps-eu, which is not connected.")).toBeTruthy();
  expect(screen.queryByText("No usage in this period")).toBeNull();
});

test("failed limits show the reason instead of an empty plan list", async () => {
  const source = createMockSource({ projects: [project("p")], sessions: [session("s")] });
  vi.spyOn(source, "usageLimits").mockResolvedValue(
    ok({
      agents: [
        {
          agent: "codex",
          state: "failed",
          message: "Sign in to read plan limits.",
          limits: null,
          readAt: null,
          spendReset: false,
        },
      ],
    }),
  );
  const { user } = renderApp({ source });
  await user.click(await screen.findByRole("button", { name: "Usage" }));
  await user.click(await screen.findByRole("button", { name: "Limits" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /.+ · Codex · Sign in to read plan limits\.$/,
  );
  expect(screen.queryByText("No plan limits reported")).toBeNull();
});

test("a report that could not be read is not told as no usage", async () => {
  const source = createMockSource({ projects: [project("p")], sessions: [session("s")] });
  vi.spyOn(source, "usageReport").mockResolvedValue(failed("The disk is full."));
  const { user } = renderApp({ source });
  await user.click(await screen.findByRole("button", { name: "Usage" }));
  expect((await screen.findByRole("alert")).textContent).toContain("The disk is full.");
  expect(screen.queryByText("No usage in this period")).toBeNull();
});

test("Claude shows reported credit types, filters expired grants across refreshes, and usage windows alone imply no credits", async () => {
  const source = createMockSource({ projects: [project("p")], sessions: [session("s")] });
  const spend = vi.spyOn(source, "spendReset");
  const mock = vi.spyOn(source, "usageLimits");
  const limits = (key: string) =>
    ok({
      agents: [
        {
          agent: "claudecode",
          state: "ok" as const,
          readAt: Date.now(),
          message: null,
          spendReset: false,
          limits: {
            plan: "Ultra",
            account: { key: key.repeat(64) },
            banked: 3,
            credits: [
              { kind: "weekly" as const, count: 1, expiresAt: Date.now() + 86400000 },
              {
                kind: "fable" as const,
                count: 2,
                expiresAt: Date.now() + (key === "a" ? 900000 : -60000),
              },
            ],
            windows: [
              {
                id: "weekly",
                label: "Weekly",
                lengthMs: 604800000,
                percentUsed: 30,
                scope: null,
                resetsAt: null,
              },
            ],
          },
        },
      ],
    });
  mock.mockResolvedValue(limits("a"));
  const { user } = renderApp({ source });
  await user.click(screen.getByRole("button", { name: "Usage" }));
  await user.click(screen.getByRole("button", { name: "Limits" }));
  expect(await screen.findAllByText("1 weekly reset")).toHaveLength(2);
  expect(mock).toHaveBeenCalledWith({ includeScopedCredits: true });
  expect(screen.getAllByText("2 Fable resets")).toHaveLength(2);
  expect(screen.getAllByText(/Expires in/)).toHaveLength(2);
  expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
  mock.mockResolvedValue(limits("b"));
  await user.click(screen.getByRole("button", { name: "Refresh usage" }));
  await waitFor(() => expect(mock).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.queryByText(/Fable reset/)).toBeNull());
  expect(screen.queryByRole("dialog")).toBeNull();
  const weekly = {
    id: "weekly",
    label: "Weekly",
    scope: null,
    lengthMs: 604800000,
    percentUsed: 72,
    resetsAt: null,
  };
  mock.mockResolvedValue(
    ok({
      agents: [
        {
          agent: "claudecode",
          state: "ok",
          message: null,
          spendReset: false,
          readAt: Date.now(),
          limits: {
            plan: "Max",
            banked: null,
            windows: [
              weekly,
              { ...weekly, id: "fable", scope: "Fable", percentUsed: 45, weeklyShare: 23 },
            ],
          },
        },
      ],
    }),
  );
  await user.click(screen.getByRole("button", { name: "Refresh usage" }));
  expect(await screen.findByText("Weekly · Fable")).toBeTruthy();
  expect(screen.getByText("Weekly · All models")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
  expect(screen.queryByText("Reset credits")).toBeNull();
  expect(screen.queryByText(/reset$/)).toBeNull();
  expect(spend).not.toHaveBeenCalled();
});

test("Claude offers one confirmed reset per kind and spends the chosen kind's handle", async () => {
  const source = createMockSource({ projects: [project("p")], sessions: [session("s")] });
  const key = "c".repeat(64);
  const later = Date.now() + 3 * 86400000;
  const entry = {
    agent: "claudecode",
    state: "ok" as const,
    readAt: Date.now(),
    message: null,
    spendReset: true,
    resetId: "r".repeat(36),
    limits: {
      plan: "Ultra",
      account: { key },
      banked: null,
      credits: [
        { kind: "weekly" as const, count: 1, expiresAt: later, handle: "w".repeat(32) },
        { kind: "fable" as const, count: 1, expiresAt: later, handle: "f".repeat(32) },
        { kind: "fable" as const, count: 1, expiresAt: later - 60000, handle: "e".repeat(32) },
      ],
      windows: [],
    },
  };
  const spend = vi.spyOn(source, "spendReset").mockResolvedValue(ok(entry));
  const mock = vi.spyOn(source, "usageLimits").mockResolvedValue(ok({ agents: [entry] }));
  const { user } = renderApp({ source });
  const click = async (name: string) => user.click(await screen.findByRole("button", { name }));
  await click("Usage");
  await click("Limits");
  expect(await screen.findAllByText("2 Fable resets")).toHaveLength(2);
  expect(screen.getAllByText(/Expires in/)).toHaveLength(3);
  expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
  const fableRow = screen.getByRole("button", { name: "Reset with a Fable reset" }).parentElement!;
  expect(fableRow.classList).toContain("usage-credit");
  expect([...fableRow.children].map((child) => child.textContent)).toEqual([
    "2 Fable resets",
    expect.stringMatching(/Expires in/),
    expect.stringMatching(/Expires in/),
    "Reset",
  ]);
  await click("Reset with a Fable reset");
  expect(await screen.findByText(/Use one Claude Code Fable reset/)).toBeTruthy();
  await click("Cancel");
  expect(spend).not.toHaveBeenCalled();
  await click("Reset with a Fable reset");
  await click("Confirm reset");
  await waitFor(() =>
    expect(spend).toHaveBeenCalledWith({
      agent: "claudecode",
      accountKey: key,
      resetId: entry.resetId,
      handle: "e".repeat(32),
    }),
  );
  expect(spend).toHaveBeenCalledTimes(1);
  expect(await screen.findByText("Reset used.")).toBeTruthy();
  await waitFor(() => expect(mock.mock.calls.length).toBeGreaterThan(1));
});

test("with several machines the price dialog saves the overrides to the machine chosen in it", async () => {
  const workspace = createWorkspace({});
  const { user } = renderApp({ workspace });
  await user.click(await screen.findByRole("button", { name: "Usage" }));
  await user.click(await screen.findByRole("button", { name: "Price overrides" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Price overrides" }));
  await user.click(dialog.getByRole("combobox", { name: "Price overrides connection" }));
  await user.click(await screen.findByRole("option", { name: "build-linux" }));
  const local = vi.spyOn(workspace.source.forMachine!("local"), "updateSettings");
  const remote = vi.spyOn(workspace.source.forMachine!("000000000001"), "updateSettings");
  await user.click(await dialog.findByRole("button", { name: "Add override" }));
  for (const [name, value] of Object.entries({
    Model: "Reef",
    Input: "0",
    Output: "1",
    "Cache read": "2",
    "Cache write": "3",
  }))
    fireEvent.change(dialog.getByRole("textbox", { name: "Row 1 " + name }), {
      target: { value },
    });
  await user.click(dialog.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(remote).toHaveBeenCalledTimes(1));
  expect(remote.mock.calls).toEqual([
    [
      {
        priceOverrides: [
          { agent: null, model: "Reef", input: 0, output: 1, cacheRead: 2, cacheWrite: 3 },
        ],
        changed: { priceOverrides: ["/reef"] },
      },
    ],
  ]);
  expect(local).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(dialog.getByRole("button", { name: "Save" })).toHaveProperty("disabled", true),
  );
  expect(dialog.getByRole<HTMLInputElement>("textbox", { name: "Row 1 Model" }).value).toBe("Reef");

  expect(dialog.getByText("These prices are the same on all your computers.")).toBeTruthy();
  await user.click(dialog.getByRole("button", { name: "Keep for this computer only" }));
  expect(remote).toHaveBeenLastCalledWith({
    priceOverrides: [expect.objectContaining({ model: "Reef" })],
    scope: "here",
  });
  expect(await dialog.findByText("Only on this computer")).toBeTruthy();
  await user.click(dialog.getByRole("button", { name: "Use the shared value" }));
  expect(await dialog.findByText("These prices are the same on all your computers.")).toBeTruthy();
});

test("typed prices are still there after the dialog closed, until they are discarded or saved", async () => {
  const source = createMockSource({ projects: [project("p")], sessions: [session("s")] });
  const { user } = renderApp({ source });
  const click = async (name: string) => user.click(await screen.findByRole("button", { name }));
  const model = () => screen.findByRole<HTMLInputElement>("textbox", { name: "Row 1 Model" });
  const reopen = async () => {
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await click("Price overrides");
  };
  await click("Usage");
  await click("Price overrides");
  await click("Add override");
  fireEvent.change(await model(), { target: { value: "Reef" } });
  await reopen();
  expect((await model()).value).toBe("Reef");
  await click("Discard draft");
  expect(screen.queryByRole("button", { name: "Discard draft" })).toBeNull();
  await reopen();
  await screen.findByRole("button", { name: "Add override" });
  expect(screen.queryByRole("textbox", { name: "Row 1 Model" })).toBeNull();
});

afterEach(() => {
  restoreRealTimers();
  vi.unstubAllEnvs();
});

test("Usage opens on the cost the first time, and later on the figures shown last", async () => {
  const source = createMockSource({ projects: [project("p")], sessions: [session("s")] });
  const { user } = renderApp({ source });
  const click = async (name: string) => user.click(await screen.findByRole("button", { name }));
  const chosen = () =>
    within(screen.getByRole("group", { name: "Usage figures" })).getByRole("button", {
      pressed: true,
    }).textContent;
  await click("Usage");
  expect(chosen()).toBe("Cost");
  await click("Tokens");
  await click("Automations");
  await click("Usage");
  expect(chosen()).toBe("Tokens");
});

test("reset times use the local date and duration, never assuming capacity returned", () => {
  vi.stubEnv("TZ", "Europe/London");
  const now = new Date(2026, 2, 18, 12).getTime();
  expect(resetTime(now + hour, now)).toBe("Resets at 13:00 (in 1h)");
  expect(resetTime(now + day + hour + 60_000, now)).toBe("Resets at 19 Mar 13:01 (in 1d 1h 1m)");
  expect(resetTime(now - 1, now)).toBe("Reset time passed");
  expect(resetTime(now, now)).toBe("Reset time passed");
  for (const value of [null, NaN, Infinity, -1, Number.MAX_SAFE_INTEGER])
    expect(resetTime(value, now)).toBe("Reset time not known");
  expect(duration(400 * day)).toBe("400d");
});

test("recorded limits, the server notice, automatic messages and another session’s message keep their order and labels, and a finished job is not a limit reset", async () => {
  useFakeClock();
  const current = session("s");
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [current, session("parent")],
    timelines: {
      s: [
        { id: "first", kind: "turn-end", time: T0, outcome: "failed", error: "Ordinary failure" },
        {
          id: "second",
          kind: "turn-end",
          time: T0,
          outcome: "failed",
          error: "Request refused",
          limit: { resetsAt: null },
        },
        { id: "notice", kind: "notice", time: T0, text: "Continuing after the reset." },
        {
          id: "automatic",
          kind: "user",
          time: T0,
          text: "Continue the task.",
          automatic: "limit-reset",
        },
        { id: "person", kind: "user", time: T0, text: "My message" },
        {
          id: "child",
          kind: "user",
          time: T0,
          text: "Message from a session",
          from: { session: "parent" },
        },
        { id: "job", kind: "user", time: T0, text: "Job finished", automatic: "job-ended" },
        {
          id: "last",
          kind: "turn-end",
          time: T0,
          outcome: "failed",
          error: "Another refusal",
          limit: { resetsAt: T0 + hour },
        },
      ],
    },
  });
  renderApp({ source });
  await act(async () => showView({ kind: "session", id: "s" }));
  vi.spyOn(source, "listAgents").mockResolvedValue(ok([agentWith(sampleAgents[0]!.id, {})]));
  await act(async () => listAgents(source, true));
  const failures = screen.getAllByRole("article", { name: "Failed" });
  expect(failures[0]?.textContent).toBe("The agent stopped because of an error.Details");
  expect(failures[1]?.textContent).toContain(
    "The usage limit is reached. The agent did not say when it ends.",
  );
  expect(failures[1]?.textContent).not.toContain("Request refused");
  fireEvent.click(within(failures[1]!).getByRole("button", { name: "Details" }));
  expect(failures[1]?.textContent).toContain("Request refused");
  expect(failures[2]?.textContent).toContain("It ends at 13:00, in 1h.");
  const label = "Sent by Whaleshark after the limit reset";
  const automatic = screen.getByRole("article", { name: label });
  expect(automatic.textContent).toContain(label);
  expect(screen.getAllByText(label)).toHaveLength(1);
  expect(screen.getByText("Job finished")).toBeTruthy();
  expect(
    screen.getByRole("article", { name: "You" }).querySelector("[data-quote-body]")!.textContent,
  ).toBe("My message");
  expect(screen.getByRole("article", { name: /Message from Session parent/ })).toBeTruthy();
  const note = screen.getByRole("note", { name: "Session notice" });
  expect(note.textContent).toBe("Continuing after the reset.");
  expect(note.compareDocumentPosition(automatic) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("the composer follows server actions and a cleared wait without sending or changing snooze", async () => {
  useFakeClock();
  const row = session("s", { state: "error", snoozedUntil: T0 + hour });
  const source = createMockSource({ projects: [project("p1")], sessions: [row] });
  const send = vi.spyOn(source, "send");
  const snooze = vi.spyOn(source, "snooze");
  renderApp({ source });
  await act(async () => showView({ kind: "session", id: "s" }));
  for (const action of ["continue", "snooze", "none"] as const) {
    act(() =>
      source.put({
        sessions: [
          { ...row, limitWait: { action, resetsAt: action === "none" ? null : T0 + hour } },
        ],
      }),
    );
    const snoozed = screen.queryByText("Snoozed until the limit resets.");
    expect(!!snoozed).toBe(action === "snooze");
    const activity = document.querySelector("[data-activity]")!;
    expect(activity.textContent).toContain(action === "none" ? "Usage limit reached" : "13:00");
  }
  act(() =>
    source.put({ sessions: [session("s", { state: "working", snoozedUntil: T0 + hour })] }),
  );
  expect(screen.queryByText(/Snoozed until the limit/)).toBeNull();
  expect(send).not.toHaveBeenCalled();
  expect(snooze).not.toHaveBeenCalled();
});

test("a price saved elsewhere survives alongside an unfinished new override", async () => {
  const source = createMockSource({ projects: [project("p")], sessions: [session("s")] });
  const { user } = renderApp({ source });
  const click = async (name: string) => user.click(await screen.findByRole("button", { name }));
  await click("Usage");
  await click("Price overrides");
  await click("Add override");
  fireEvent.change(screen.getByLabelText("Row 1 Model"), { target: { value: "Reef" } });
  const remote = { agent: null, model: "Kelp", input: 4, output: 3, cacheRead: 2, cacheWrite: 1 };
  await act(async () => {
    await source.updateSettings({ priceOverrides: [remote] });
  });
  expect(screen.queryByDisplayValue("Reef")).toBeTruthy();
  expect(screen.getByDisplayValue("Kelp")).toBeTruthy();
  for (const input of screen.getAllByRole<HTMLInputElement>("textbox", { name: /^Row 1 / }))
    if (!input.value) fireEvent.change(input, { target: { value: "1.0" } });
  const save = vi.spyOn(source, "updateSettings");
  await click("Save");
  expect(save).toHaveBeenCalledWith({
    priceOverrides: expect.arrayContaining([
      remote,
      { ...remote, model: "Reef", input: 1, output: 1, cacheRead: 1 },
    ]),
    changed: { priceOverrides: ["/reef"] },
  });
  expect(screen.queryByRole("button", { name: "Discard draft" })).toBeNull();
});

test("opening prices during a session report loads both prices and the next page", async () => {
  const source = createMockSource({ projects: [project("p")], sessions: [session("s")] });
  const report = source.usageReport;
  const page = deferred<void>();
  const calls = vi.spyOn(source, "usageReport").mockImplementation(async (query) => {
    const result = await report(query);
    if (result.ok && query.by === "session" && !query.offset) {
      await page.promise;
      result.value.next = 200;
    }
    return result;
  });
  const { user } = renderApp({ source });
  await user.click(await screen.findByRole("button", { name: "Usage" }));
  await user.click(await screen.findByRole("button", { name: "Cost" }));
  await user.click(await screen.findByRole("combobox", { name: "Breakdown" }));
  await user.click(await screen.findByRole("option", { name: "Session" }));
  await user.click(await screen.findByRole("button", { name: "Price overrides" }));
  await screen.findByText("Reading the price table…");
  page.resolve();
  await waitFor(() => expect(calls).toHaveBeenCalledWith(expect.objectContaining({ offset: 200 })));
  expect(await screen.findByRole("button", { name: "Add override" })).toBeTruthy();
});

async function editPrices() {
  const source = createMockSource({ projects: [project("p")], sessions: [session("s")] });
  const reef = { agent: null, model: "Reef", input: 4, output: 3, cacheRead: 2, cacheWrite: 1 };
  const kelp = { ...reef, model: "Kelp", input: 8 };
  await source.updateSettings({ priceOverrides: [reef, kelp] });
  const { user } = renderApp({ source });
  const click = async (name: string) => user.click(await screen.findByRole("button", { name }));
  await click("Usage");
  await click("Price overrides");
  await screen.findByDisplayValue("Reef");
  return { source, user, click, reef, kelp };
}

test("reopening halfway through a rename keeps the existing price with the same name", async () => {
  const { source, user, click, reef, kelp } = await editPrices();
  fireEvent.change(screen.getByDisplayValue("Reef"), { target: { value: "Kelp" } });
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await click("Price overrides");
  expect(await screen.findAllByDisplayValue("Kelp")).toHaveLength(2);
  fireEvent.change(screen.getByLabelText("Row 1 Model"), { target: { value: "Kelp2" } });
  await click("Save");
  expect(source.getState()?.settings?.priceOverrides).toEqual([{ ...reef, model: "Kelp2" }, kelp]);
});

test("a matching remote removal ends the draft before the price is recreated", async () => {
  const { source, click, reef, kelp } = await editPrices();
  await click("Remove row 1");
  await act(async () => {
    await source.updateSettings({ priceOverrides: [kelp] });
  });
  expect(screen.queryByRole("button", { name: "Discard draft" })).toBeNull();
  const recreated = { ...reef, input: 9 };
  await act(async () => {
    await source.updateSettings({ priceOverrides: [kelp, recreated] });
  });
  expect(screen.queryByDisplayValue("Reef")).toBeTruthy();
  fireEvent.change(screen.getByDisplayValue("Kelp"), { target: { value: "Kelp2" } });
  await click("Save");
  expect(source.getState()?.settings?.priceOverrides).toEqual([
    { ...kelp, model: "Kelp2" },
    recreated,
  ]);
});
