import { connectionId } from "./usage";
import { createWorkspace } from "../machines/workspace";
import { waitFor } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { screen } from "@testing-library/react";
import { createMockSource } from "../sessions/mock";
import { renderApp } from "../test/app";
import { project, session } from "../test/sessions";
import { ok } from "../sessions/project-actions";

test("Usage hides the account until requested, simulates a reset and separates history from limits", async () => {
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
  await click("Dry run");
  expect(spend).not.toHaveBeenCalled();
  expect(screen.queryByText("me@example.org")).toBeNull();
  await click("Reveal account");
  expect(screen.getByText("me@example.org")).toBeTruthy();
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
  expect(screen.getAllByRole("button", { name: "Dry run" })).toHaveLength(1);
});

test("Claude previews only reported windows and returns Fable's share without spending a reset", async () => {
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
  const buttons = await screen.findAllByRole("button", { name: "Dry run" });
  expect(buttons).toHaveLength(2);
  expect(screen.getByRole("link", { name: /Check resets/ }).getAttribute("href")).toBe(
    "https://claude.ai/settings/usage",
  );
  expect(screen.queryByText("5h reset")).toBeNull();
  await user.click(buttons[0]!);
  expect(screen.getByText("Weekly · All models · 28% → 100% left")).toBeTruthy();
  await user.click(buttons[1]!);
  expect(screen.getByText("Weekly · Fable · 55% → 100% left")).toBeTruthy();
  expect(screen.getByText("Weekly · All models · 28% → 51% left")).toBeTruthy();
  expect(spend).not.toHaveBeenCalled();
});
