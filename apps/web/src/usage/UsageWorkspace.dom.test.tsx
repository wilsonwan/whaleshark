import { connectionId } from "./usage";
import { createWorkspace } from "../machines/workspace";
import { fireEvent, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { screen } from "@testing-library/react";
import { createMockSource } from "../sessions/mock";
import { renderApp } from "../test/app";
import { project, session } from "../test/sessions";
import { ok } from "../sessions/project-actions";

test("Usage hides the account until requested, requires reset confirmation and separates history from limits", async () => {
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
  expect(
    await screen.findByRole("button", { name: /Codex.*workstation.*build-linux.*1 reset/ }),
  ).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "Reset" })).toHaveLength(1);
});

test("Claude usage windows alone do not imply available credits", async () => {
  const source = createMockSource({ projects: [project("p")], sessions: [session("s")] });
  const spend = vi.spyOn(source, "spendReset");
  const weekly = {
    id: "weekly",
    label: "Weekly",
    scope: null,
    lengthMs: 604800000,
    percentUsed: 72,
    resetsAt: null,
  };
  vi.spyOn(source, "usageLimits").mockResolvedValue(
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
  const { user } = renderApp({ source });
  await user.click(screen.getByRole("button", { name: "Usage" }));
  expect(await screen.findByText("Weekly · Fable")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
  expect(screen.queryByText("Reset credits")).toBeNull();
  expect(spend).not.toHaveBeenCalled();
});

test("Claude shows reported credit types and filters expired grants across refreshes", async () => {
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
      handle: "e".repeat(32),
    }),
  );
  expect(spend).toHaveBeenCalledTimes(1);
  expect(await screen.findByText("Reset used.")).toBeTruthy();
  await waitFor(() => expect(mock.mock.calls.length).toBeGreaterThan(1));
});

test("Price overrides opens from the icon left of Refresh and saves to the machine", async () => {
  const source = createMockSource({ projects: [project("p")], sessions: [session("s")] });
  const save = vi.spyOn(source, "updateSettings");
  const { user } = renderApp({ source });
  await user.click(await screen.findByRole("button", { name: "Usage" }));
  const open = await screen.findByRole("button", { name: "Price overrides" });
  expect(open.nextElementSibling?.getAttribute("aria-label")).toBe("Refresh usage");
  await user.click(open);
  const dialog = within(await screen.findByRole("dialog", { name: "Price overrides" }));
  await user.click(await dialog.findByRole("button", { name: "Add override" }));
  for (const [name, value] of Object.entries({
    Model: "Atlas",
    Input: "0",
    Output: "10",
    "Cache read": "1",
    "Cache write": "3",
  }))
    fireEvent.change(dialog.getByRole("textbox", { name: "Row 1 " + name }), {
      target: { value },
    });
  await user.click(dialog.getByRole("button", { name: "Save" }));
  expect(save.mock.calls).toEqual([
    [
      {
        priceOverrides: [
          { agent: null, model: "Atlas", input: 0, output: 10, cacheRead: 1, cacheWrite: 3 },
        ],
      },
    ],
  ]);
  await waitFor(() =>
    expect(dialog.getByRole("button", { name: "Save" })).toHaveProperty("disabled", true),
  );
  expect(dialog.getByRole<HTMLInputElement>("textbox", { name: "Row 1 Model" }).value).toBe(
    "Atlas",
  );
});

test("with several machines the price dialog saves to the machine chosen in it", async () => {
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
  expect(local).not.toHaveBeenCalled();
});

test("Cost shows the totals under the graph and the token mix in its own colours", async () => {
  const source = createMockSource({ projects: [project("p")], sessions: [session("s")] });
  const { user } = renderApp({ source });
  await user.click(await screen.findByRole("button", { name: "Usage" }));
  await user.click(await screen.findByRole("button", { name: "Cost" }));
  const totals = await screen.findByRole("article", { name: "Totals" });
  expect(screen.getByText("1 session")).toBeTruthy();
  expect(screen.queryByText(/unpriced tokens/)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Tokens" }));
  expect(await screen.findByText("1 session")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Cost" }));
  expect([...totals.children].map((item) => item.firstElementChild?.textContent)).toEqual([
    "Cache savings",
    "Output",
    "Uncached input",
    "Cached input",
    "Total tokens processed",
  ]);
  expect(totals.previousElementSibling?.querySelector("svg[role=img]")).toBeTruthy();
  const mix = screen.getByText("Token mix").parentElement!;
  expect(
    ["Input", "Output", "Cache read", "Cache write"].map(
      (label) => within(mix).getByText(label).querySelector("span")?.style.background,
    ),
  ).toEqual([
    "var(--usage-input)",
    "var(--usage-output)",
    "var(--usage-cache-read)",
    "var(--usage-cache-write)",
  ]);
});
