import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test } from "vite-plus/test";
import { createMockSource } from "../sessions/mock";
import type { Session } from "../sessions/model";
import { renderApp } from "../test/app";
import { hour, minute, project, session } from "../test/sessions";

// Base UI's dialog does not move focus while a fake Date stands still, so these run on the
// real clock.
const T0 = Date.now();

const projects = [project("p1", "whaleshark"), project("p2", "api-gateway")];

function start(sessions: Session[]) {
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
    .getAllByRole("group")
    .map((group) => document.getElementById(group.getAttribute("aria-labelledby")!)?.textContent);
}

function sessionOptions(dialog: HTMLElement) {
  const group = within(dialog).queryByRole("group", { name: "Sessions" });
  return group
    ? within(group)
        .getAllByRole("option")
        .map((option) => option.querySelector(".truncate")?.textContent)
    : [];
}

function highlighted() {
  return document.querySelector("[role=option][data-highlighted]")?.querySelector(".truncate")
    ?.textContent;
}

describe("sessions in the palette", () => {
  test("show only while the field has text, above the commands", async () => {
    const { user } = start([session("a", { title: "Settings copy" })]);
    const dialog = await openPalette(user);
    expect(within(dialog).queryByRole("group", { name: "Sessions" })).toBeNull();
    await user.keyboard("settings");
    expect(sessionOptions(dialog)).toEqual(["Settings copy"]);
    const groups = within(dialog).getAllByRole("group");
    expect(
      groups.map(
        (group) =>
          group.getAttribute("aria-labelledby") &&
          within(group).getAllByText(/^(Sessions|Commands)$/)[0]!.textContent,
      ),
    ).toEqual(["Sessions", "Commands"]);
    await waitFor(() => expect(highlighted()).toBe("Settings copy"));
    await user.clear(within(dialog).getByRole("combobox"));
    expect(within(dialog).queryByRole("group", { name: "Sessions" })).toBeNull();
    expect(groupLabels(dialog)).toEqual(["Commands"]);
  });

  test("match every word in the title or the project's name, in any order, ignoring case", async () => {
    const { user } = start([
      session("a", { title: "Fix retry headers", project: "p2", lastActivity: T0 }),
      session("b", { title: "Fix the sidebar", project: "p1", lastActivity: T0 - minute }),
      session("c", { title: "", project: "p2", lastActivity: T0 - hour }),
    ]);
    const dialog = await openPalette(user);
    await user.keyboard("GATEWAY fix");
    expect(sessionOptions(dialog)).toEqual(["Fix retry headers"]);
    await user.clear(within(dialog).getByRole("combobox"));
    await user.keyboard("gateway");
    expect(sessionOptions(dialog)).toEqual(["Fix retry headers", "New session"]);
    await user.clear(within(dialog).getByRole("combobox"));
    await user.keyboard("new session");
    expect(sessionOptions(dialog)).toEqual([]);
  });

  test("include snoozed and archived sessions with their badge, newest first, at most 10", async () => {
    const many = Array.from({ length: 12 }, (_, index) =>
      session(`s${index}`, { title: `Task ${index}`, lastActivity: T0 - index * minute }),
    );
    many[0] = session("s0", { title: "Task 0", lastActivity: T0, snoozedUntil: T0 + hour });
    many[1] = session("s1", { title: "Task 1", lastActivity: T0 - minute, archivedAt: T0 });
    const { user } = start(many);
    const dialog = await openPalette(user);
    await user.keyboard("task");
    expect(sessionOptions(dialog)).toEqual(Array.from({ length: 10 }, (_, i) => `Task ${i}`));
    const options = within(within(dialog).getByRole("group", { name: "Sessions" })).getAllByRole(
      "option",
    );
    expect(options[0]!.textContent).toContain("Snoozed");
    expect(options[0]!.textContent).toContain("whaleshark");
    expect(options[1]!.textContent).toContain("Archived");
    expect(options[2]!.textContent).not.toMatch(/Snoozed|Archived/);
  });

  test("Enter opens the highlighted session and closes the palette", async () => {
    const { user } = start([session("a", { title: "Open me", unread: true })]);
    await openPalette(user);
    await user.keyboard("open me");
    await waitFor(() => expect(highlighted()).toBe("Open me"));
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const main = screen.getByRole("main", { name: "Main" });
    expect(within(main).getByText("Open me")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /^Open me,/ }).getAttribute("aria-label"),
    ).not.toContain("unread");
  });

  test("a click opens a session", async () => {
    const { user } = start([session("a", { title: "Click me" })]);
    await openPalette(user);
    await user.keyboard("click");
    await user.click(screen.getByRole("option", { name: /Click me/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("button", { name: /^Click me,/ }).getAttribute("aria-current")).toBe(
      "page",
    );
  });

  test("No matches shows when neither group has a match", async () => {
    const { user } = start([session("a", { title: "Something" })]);
    const dialog = await openPalette(user);
    await user.keyboard("zzz");
    expect(within(dialog).getByText("No matches")).toBeTruthy();
    await user.clear(within(dialog).getByRole("combobox"));
    await user.keyboard("something");
    expect(within(dialog).queryByText("No matches")).toBeNull();
  });
});
