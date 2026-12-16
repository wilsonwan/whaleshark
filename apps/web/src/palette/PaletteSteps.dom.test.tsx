import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test } from "vite-plus/test";
import { currentView, getHistory, showView } from "../history/history";
import { getLayout } from "../layout/layout";
import { memoryFor, newMachine } from "../new-session/memory";
import { createMockSource } from "../sessions/mock";
import type { Session } from "../sessions/model";
import { renderApp } from "../test/app";
import { project, session } from "../test/sessions";
import { getAppearance } from "../theme/appearance";

const projects = [project("p1", "whaleshark"), project("p2", "api-gateway")];

function start(sessions: Session[] = []) {
  const source = createMockSource({ projects, sessions });
  return { ...renderApp({ source }), source };
}

async function openPalette(user: ReturnType<typeof renderApp>["user"]) {
  await user.keyboard("{Control>}k{/Control}");
  const dialog = await screen.findByRole("dialog", { name: "Command palette" });
  await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole("combobox")));
  return dialog;
}

function groupLabels(dialog: HTMLElement) {
  return within(dialog)
    .queryAllByRole("group")
    .map((group) => document.getElementById(group.getAttribute("aria-labelledby")!)?.textContent);
}

function options(dialog: HTMLElement, group: string) {
  return within(within(dialog).getByRole("group", { name: group }))
    .getAllByRole("option")
    .map((option) => option.querySelector(".truncate")?.textContent);
}

function highlighted() {
  return document.querySelector("[role=option][data-highlighted]")?.querySelector(".truncate")
    ?.textContent;
}

describe("the palette before anything is typed", () => {
  test("shows the open session's commands, the sessions opened before it and then the rest", async () => {
    const { user } = start([
      session("a", { title: "First task" }),
      session("b", { title: "Second task" }),
      session("c", { title: "Third task" }),
    ]);
    await user.click(screen.getByRole("button", { name: /^First task,/ }));
    await user.click(screen.getByRole("button", { name: /^Third task,/ }));
    await user.click(screen.getByRole("button", { name: /^Second task,/ }));
    const dialog = await openPalette(user);
    expect(groupLabels(dialog)).toEqual(["This session", "Recent sessions", "Commands"]);
    expect(options(dialog, "Recent sessions")).toEqual(["Third task", "First task"]);
    expect(options(dialog, "This session")).not.toContain("Open settings");
    const recent = within(
      within(dialog).getByRole("group", { name: "Recent sessions" }),
    ).getAllByRole("option")[0]!;
    expect(recent.textContent).toContain("just now");
    await user.click(recent);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(currentView(getHistory())).toEqual({ kind: "session", id: "c" });
  });

  test("never preselects Stop the agent, which comes last in This session", async () => {
    const { user } = start([session("a", { title: "Busy task", state: "working" })]);
    await user.click(screen.getByRole("button", { name: /^Busy task,/ }));
    const dialog = await openPalette(user);
    const here = options(dialog, "This session");
    expect(here.at(-1)).toBe("Stop the agent");
    await waitFor(() => expect(highlighted()).toBeTruthy());
    expect(highlighted()).not.toBe("Stop the agent");
  });

  test("puts the commands run most often first", async () => {
    const { user } = start();
    let dialog = await openPalette(user);
    await waitFor(() => expect(highlighted()).toBe("Open settings"));
    for (let time = 0; time < 2; time++) {
      await user.keyboard("toggle sidebar{Enter}");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      dialog = await openPalette(user);
    }
    expect(getLayout().state.sidebar).toBe(true);
    expect(options(dialog, "Commands")[0]).toBe("Toggle sidebar");
  });
});

describe("the palette while typing", () => {
  test("> limits it to commands", async () => {
    const { user } = start([session("a", { title: "Settings copy" })]);
    const dialog = await openPalette(user);
    await user.keyboard("settings");
    expect(groupLabels(dialog)).toEqual(["Commands", "Sessions", "Settings"]);
    await user.clear(within(dialog).getByRole("combobox"));
    await user.keyboard(">settings");
    expect(groupLabels(dialog)).toEqual(["Commands"]);
    await user.keyboard("zzz");
    expect(within(dialog).getByText("No command matches")).toBeTruthy();
  });

  test("finds projects, and choosing one starts a new session there", async () => {
    const { user } = start();
    const dialog = await openPalette(user);
    await user.keyboard("gateway");
    expect(options(dialog, "Projects")).toEqual(["api-gateway"]);
    await user.click(within(dialog).getByRole("option", { name: /api-gateway/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(currentView(getHistory())).toEqual({ kind: "new" });
    expect(memoryFor(newMachine()).project).toBe("p2");
  });

  test("finds automations by name and opens one", async () => {
    const { user } = start();
    act(() => showView({ kind: "schedules", machine: "local" }));
    await user.click(await screen.findByRole("button", { name: /^Morning briefing/ }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("button", { name: "Morning briefing" })).toBeTruthy();
    const dialog = await openPalette(user);
    await user.keyboard("briefing");
    await waitFor(() => expect(options(dialog, "Automations")).toEqual(["Morning briefing"]));
    await user.click(within(dialog).getByRole("option", { name: /Morning briefing/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(currentView(getHistory())).toMatchObject({
      kind: "schedules",
      machine: "local",
      id: expect.any(String),
    });
  });
});

describe("second steps", () => {
  test("New session in… lists projects, and Backspace and Esc step back", async () => {
    const { user } = start();
    const dialog = await openPalette(user);
    await user.keyboard("new session in{Enter}");
    const field = within(dialog).getByRole("combobox", { name: "New session in…" });
    expect(document.activeElement).toBe(field);
    expect(options(dialog, "Projects")).toEqual(["whaleshark", "api-gateway"]);
    await user.keyboard("{Backspace}");
    expect(
      within(dialog).getByRole("combobox", { name: "Search commands and sessions" }),
    ).toBeTruthy();
    expect(groupLabels(dialog)).toContain("Commands");
    await user.keyboard("new session in{Enter}");
    await user.keyboard("api");
    expect(options(dialog, "Projects")).toEqual(["api-gateway"]);
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "Command palette" })).toBeTruthy();
    expect(
      within(dialog).getByRole("combobox", { name: "Search commands and sessions" }),
    ).toBeTruthy();
    await user.keyboard("new session in{Enter}{ArrowDown}{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(currentView(getHistory())).toEqual({ kind: "new" });
    expect(memoryFor(newMachine()).project).toBe("p2");
  });

  test("Colour mode… marks the mode in use and sets the one chosen", async () => {
    const { user } = start();
    const dialog = await openPalette(user);
    await user.keyboard(">colour mode{Enter}");
    expect(options(dialog, "Colour mode")).toEqual(["System", "Light", "Dark"]);
    expect(within(dialog).getByText("In use")).toBeTruthy();
    await user.keyboard("dark{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(getAppearance().mode).toBe("dark");
  });
});
