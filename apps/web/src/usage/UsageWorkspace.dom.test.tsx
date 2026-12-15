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
  await user.click(screen.getByLabelText("Usage scope"));
  await user.click(await screen.findByRole("option", { name: "WhaleShark only" }));
  expect(report.mock.calls.at(-1)?.[0]).toMatchObject({ scope: "whaleshark", by: "model" });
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
