import claude from "@lobehub/icons-static-svg/icons/claude-color.svg";
import { act, screen, within, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { renderApp } from "../test/app";
import { project, session, needing } from "../test/sessions";
import { connectedState } from "../test/server";
import type { SourceMachine } from "./data";
import { createMockSource } from "./mock";
import { linkIssue, rememberIssue } from "./issue-link";
import { setSidebarGrouping } from "./sidebar-grouping";
import { setRowIcon } from "./row-icon";

const studio: SourceMachine = {
  id: "local",
  name: "studio",
  kind: "local",
  active: true,
  connection: {
    source: "server",
    state: connectedState(1),
    machine: "studio",
    live: true,
    tooOld: false,
  },
  settings: null,
  archivedCount: 0,
};

function start() {
  const source = createMockSource({
    projects: [project("p1", "whaleshark"), project("p2", "pilotfish")],
    sessions: [
      session("pinned", {
        title: "Pinned work",
        pinnedAt: 1,
        agent: "claudecode",
        agentName: "Claude Code",
        state: "done",
        lastActivity: 1,
        worktree: { branch: "ui/cards", state: "ready" },
        pullRequest: { number: 184, state: "merged", checks: "passed", failed: 0, pending: 0 },
      }),
      session("plain", { title: "Restore", state: "idle", lastActivity: 20 }),
      needing("waiting", "approval", 10, { title: "Review", project: "p2", lastActivity: 10 }),
    ],
  });
  const list = source.getState;
  let last = { ...list()!, machines: [studio] };
  source.getState = () => {
    const { sessions } = list()!;
    if (sessions !== last.sessions) last = { ...list()!, machines: [studio] };
    return last;
  };
  return { ...renderApp({ source }), source };
}
function card(title: string) {
  return screen.getByRole("button", { name: new RegExp("^" + title + ",") });
}
test("session cards keep pinned rows first and show project, branch, machine and optional links", async () => {
  start();
  const list = screen.getByRole("list", { name: "Sessions" });
  expect(
    [...list.querySelectorAll("[data-row-id]")].map((row) => row.getAttribute("data-row-id")),
  ).toEqual(["pinned", "plain", "waiting"]);
  const pinned = card("Pinned work");
  expect(pinned.querySelector("[data-pinned]")).toBeTruthy();
  expect(pinned.querySelector("[data-project-icon]")).toBeTruthy();
  expect(pinned.textContent).toContain("whalesharkstudio");
  expect(pinned.textContent).toContain("ui/cards");
  expect(pinned.querySelector('[data-icon="merged"]')).toBeTruthy();
  expect(card("Review").textContent).toContain("Needs you");
  expect(await within(card("Restore")).findByText("main")).toBeTruthy();
  expect(card("Restore").textContent).not.toContain("#");
  act(() => {
    rememberIssue("p1", { number: 97, state: "open", stateReason: null });
    linkIssue("p1", "plain", 97);
  });
  expect(within(card("Restore")).getByTitle("Issue #97 · open")).toBeTruthy();
  act(() => setSidebarGrouping("project"));
  expect(within(list).getByText("Pinned")).toBeTruthy();
  act(() => setSidebarGrouping("none"));
});
test("session card actions snooze and archive without opening the session", async () => {
  const { source, user } = start();
  const snooze = vi.spyOn(source, "snooze");
  const archive = vi.spyOn(source, "archive");
  const row = card("Restore");
  await user.hover(row);
  await user.click(within(row.parentElement!).getByRole("button", { name: "Snooze" }));
  await user.click(await screen.findByRole("menuitem", { name: "For 1 hour" }));
  await waitFor(() => expect(snooze).toHaveBeenCalledWith("plain", expect.any(Number)));
  await user.click(await screen.findByRole("button", { name: "Undo" }));
  expect(card("Restore")).toBeTruthy();
  const pinned = card("Pinned work");
  await user.hover(pinned);
  await user.click(within(pinned.parentElement!).getByRole("button", { name: "Archive" }));
  await waitFor(() => expect(archive).toHaveBeenCalledWith("pinned"));
  expect(screen.queryByRole("button", { name: /^Pinned work,/ })).toBeNull();
});

test("the setting puts the project's or the agent's icon in front of each row, and only one", () => {
  start();
  const icons = () => {
    const row = card("Pinned work");
    return [row.querySelector("[data-project-icon]"), row.querySelector("[data-agent]")];
  };
  const named = card("Pinned work").getAttribute("aria-label");
  expect(icons().map(Boolean)).toEqual([true, false]);
  act(() => setRowIcon("agent"));
  expect(icons().map(Boolean)).toEqual([false, true]);
  expect(icons()[1]?.querySelector("img")?.getAttribute("src")).toBe(claude);
  expect(card("Pinned work").textContent).toContain("whaleshark");
  expect(card("Pinned work").querySelector("[data-pinned]")).toBeTruthy();
  expect(card("Pinned work").getAttribute("aria-label")).toBe(named);
  act(() => setRowIcon("project"));
  expect(icons().map(Boolean)).toEqual([true, false]);
});
