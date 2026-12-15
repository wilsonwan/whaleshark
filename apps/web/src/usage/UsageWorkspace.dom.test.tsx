import { connectionId } from "./usage";
import { createWorkspace } from "../machines/workspace";
import { waitFor } from "@testing-library/react";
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
  expect(screen.getByText("user@example.com").className).toContain("blur-xs");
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
    await screen.findByRole("button", { name: /Codex.*This computer.*build-linux.*1 reset/ }),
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
