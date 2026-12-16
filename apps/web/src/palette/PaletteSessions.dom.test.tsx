import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import { createMockSource, type MockOptions } from "../sessions/mock";
import type { Session } from "../sessions/model";
import { createWorkspace } from "../machines/workspace";
import { renderApp } from "../test/app";
import { archivedEntity, flush, liveSource, restart, result, sessionEntity } from "../test/server";
import { hour, minute, project, session } from "../test/sessions";

// Base UI's dialog does not move focus while a fake Date stands still, so these run on the
// real clock.
const T0 = Date.now();

const projects = [project("p1", "whaleshark"), project("p2", "api-gateway")];

function start(sessions: Session[], options: MockOptions = {}) {
  const source = createMockSource({ projects, sessions }, options);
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
  test("show only while the field has text, below the commands", async () => {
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
          within(group).getAllByText(/^(Sessions|Commands|Settings)$/)[0]!.textContent,
      ),
    ).toEqual(["Commands", "Sessions", "Settings"]);
    await waitFor(() => expect(highlighted()).toBe("Open settings"));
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

  test("include snoozed and archived sessions with their badge, newest first, five until all 10 are asked for", async () => {
    const many = Array.from({ length: 12 }, (_, index) =>
      session(`s${index}`, { title: `Task ${index}`, lastActivity: T0 - index * minute }),
    );
    many[0] = session("s0", { title: "Task 0", lastActivity: T0, snoozedUntil: T0 + hour });
    many[1] = session("s1", { title: "Task 1", lastActivity: T0 - minute, archivedAt: T0 });
    const { user } = start(many);
    const dialog = await openPalette(user);
    await user.keyboard("task");
    expect(sessionOptions(dialog)).toEqual([
      ...Array.from({ length: 5 }, (_, i) => `Task ${i}`),
      "Show all 10",
    ]);
    await user.click(within(dialog).getByRole("option", { name: "Show all 10" }));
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
    const { user } = start([session("a", { title: "Zebra notes", unread: true })]);
    await openPalette(user);
    await user.keyboard("zebra");
    await waitFor(() => expect(highlighted()).toBe("Zebra notes"));
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const main = screen.getByRole("main", { name: "Main" });
    expect(within(main).getByText("Zebra notes")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /^Zebra notes,/ }).getAttribute("aria-label"),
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
    expect(within(dialog).getByText("No matches for “zzz”")).toBeTruthy();
    await user.clear(within(dialog).getByRole("combobox"));
    await user.keyboard("something");
    expect(within(dialog).queryByText(/No matches/)).toBeNull();
  });
});

describe("archived sessions from the server in the palette", () => {
  function reconnect() {
    const listed = [0, 1, 2].map((index) =>
      session(`n${index}`, { title: `Reconnect n${index}`, lastActivity: T0 - 2 * index * minute }),
    );
    const archived = Array.from({ length: 12 }, (_, index) =>
      session(`a${index}`, {
        title: `Reconnect a${index}`,
        lastActivity: T0 - (2 * index + 1) * minute,
        archivedAt: T0 - index * minute,
      }),
    );
    return [...listed, ...archived];
  }

  function heldSearches() {
    let release: (failure?: { message: string }) => void = () => {};
    const opened = new Promise<{ message: string } | undefined>((resolve) => {
      release = (failure) => resolve(failure);
    });
    const gate: MockOptions["gate"] = (action) =>
      action === "search archived" ? opened : undefined;
    return { gate, release: (failure?: { message: string }) => release(failure) };
  }

  test("the sessions not archived show at once, and the archived matches fill the group in order to 10", async () => {
    const held = heldSearches();
    const { user } = start(reconnect(), { gate: held.gate });
    const dialog = await openPalette(user);
    await user.keyboard("reconnect");
    expect(sessionOptions(dialog)).toEqual(["Reconnect n0", "Reconnect n1", "Reconnect n2"]);
    await act(async () => held.release());
    await waitFor(() => expect(sessionOptions(dialog)).toHaveLength(6));
    await user.click(within(dialog).getByRole("option", { name: "Show all 10" }));
    expect(sessionOptions(dialog)).toEqual([
      "Reconnect n0",
      "Reconnect a0",
      "Reconnect n1",
      "Reconnect a1",
      "Reconnect n2",
      "Reconnect a2",
      "Reconnect a3",
      "Reconnect a4",
      "Reconnect a5",
      "Reconnect a6",
    ]);
    const options = within(within(dialog).getByRole("group", { name: "Sessions" })).getAllByRole(
      "option",
    );
    expect(options[1]!.textContent).toContain("Archived");
    expect(options[0]!.textContent).not.toContain("Archived");
  });

  test("results that arrive later do not move the highlight", async () => {
    const held = heldSearches();
    const { user } = start(reconnect(), { gate: held.gate });
    await openPalette(user);
    await user.keyboard("reconnect");
    await waitFor(() => expect(highlighted()).toBe("Reconnect n0"));
    await user.keyboard("{ArrowDown}");
    expect(highlighted()).toBe("Reconnect n1");
    await act(async () => held.release());
    await waitFor(() => expect(screen.getByRole("option", { name: "Show all 10" })).toBeTruthy());
    expect(highlighted()).toBe("Reconnect n1");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      screen.getByRole("button", { name: /^Reconnect n1,/ }).getAttribute("aria-current"),
    ).toBe("page");
  });

  test("typing while the archived results arrive keeps one highlight and never loops", async () => {
    const errors = vi.spyOn(console, "error");
    const held = heldSearches();
    const { user } = start(reconnect(), { gate: held.gate });
    await openPalette(user);
    await user.keyboard("reconn");
    await user.keyboard("{ArrowDown}");
    await act(async () => held.release());
    await user.keyboard("ect");
    await user.keyboard("{ArrowDown}{ArrowUp}{Backspace}t");
    await waitFor(() => expect(screen.getByRole("option", { name: "Show all 10" })).toBeTruthy());
    expect(document.querySelectorAll("[role=option][data-highlighted]")).toHaveLength(1);
    expect(errors.mock.calls.flat().join(" ")).not.toContain("Maximum update depth");
    errors.mockRestore();
  });

  test("a result newer than the highlighted session goes above it, and the highlight stays", async () => {
    const held = heldSearches();
    const { user } = start(
      [
        session("n", { title: "Reconnect listed", lastActivity: T0 - hour }),
        session("a", { title: "Reconnect old", lastActivity: T0, archivedAt: T0 }),
      ],
      { gate: held.gate },
    );
    const dialog = await openPalette(user);
    await user.keyboard("reconnect");
    await waitFor(() => expect(highlighted()).toBe("Reconnect listed"));
    await act(async () => held.release());
    await waitFor(() =>
      expect(sessionOptions(dialog)).toEqual(["Reconnect old", "Reconnect listed"]),
    );
    expect(highlighted()).toBe("Reconnect listed");
  });

  test("with nothing held, the first result to arrive is highlighted", async () => {
    const held = heldSearches();
    const { user } = start(
      [session("a", { title: "Gone", archivedAt: T0, lastActivity: T0 }), session("b")],
      { gate: held.gate },
    );
    const dialog = await openPalette(user);
    await user.keyboard("gone");
    expect(sessionOptions(dialog)).toEqual([]);
    await act(async () => held.release());
    await waitFor(() => expect(sessionOptions(dialog)).toEqual(["Gone"]));
    await waitFor(() => expect(highlighted()).toBe("Gone"));
  });

  test("a failed search adds nothing and shows nothing", async () => {
    const held = heldSearches();
    const { user } = start(reconnect(), { gate: held.gate });
    const dialog = await openPalette(user);
    await user.keyboard("reconnect");
    await act(async () => held.release({ message: "The server did not answer in time" }));
    expect(sessionOptions(dialog)).toEqual(["Reconnect n0", "Reconnect n1", "Reconnect n2"]);
    expect(within(dialog).queryByText(/did not answer/)).toBeNull();
  });

  test("a result for a text that is no longer the field's is not shown", async () => {
    let release: () => void = () => {};
    const { user, source } = start(reconnect());
    const search = source.searchArchived;
    vi.spyOn(source, "searchArchived").mockImplementation(
      (text) => new Promise((resolve) => (release = () => void search(text).then(resolve))),
    );
    const dialog = await openPalette(user);
    await user.keyboard("reconnect");
    const stale = release;
    await user.clear(within(dialog).getByRole("combobox"));
    await user.keyboard("n1");
    await act(async () => stale());
    expect(sessionOptions(dialog)).toEqual(["Reconnect n1"]);
  });

  describe("when the server restarts while one is listed", () => {
    async function listed() {
      const { fake, source } = await liveSource({ entities: [sessionEntity("b", 1)] });
      const { user } = renderApp({ source });
      const dialog = await openPalette(user);
      await user.click(within(dialog).getByRole("combobox"));
      await user.paste("old work");
      await act(async () => {
        fake.replyTo(
          "sessions.archived",
          result({
            epoch: "e1",
            sessions: [archivedEntity("a", 1, 100, { title: "Old work" })],
            next: null,
          }),
        );
        await flush();
      });
      expect(sessionOptions(dialog)).toEqual(["Old work"]);
      await act(() => restart(fake, [sessionEntity("b", 1)]));
      return { fake, user, dialog };
    }

    test("it stays, and opens its session", async () => {
      const { user, dialog } = await listed();
      expect(sessionOptions(dialog)).toEqual(["Old work"]);
      await user.click(within(dialog).getByRole("option", { name: /Old work/ }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      const main = screen.getByRole("main", { name: "Main" });
      expect(within(main).getByText("Old work")).toBeTruthy();
      expect(document.querySelector('[data-view="session"]')).not.toBeNull();
    });

    test("it leaves the list when the server no longer has it", async () => {
      const { fake, dialog } = await listed();
      await act(async () => {
        fake.replyTo("sessions.get", result({ epoch: "e2", sessions: [], missing: ["a"] }, 2));
        await flush();
      });
      expect(sessionOptions(dialog)).toEqual([]);
    });
  });

  test("opening an archived match opens its session", async () => {
    const { user } = start([
      session("a", { title: "Old work", archivedAt: T0 - minute, lastActivity: T0 - hour }),
      session("b"),
    ]);
    const dialog = await openPalette(user);
    await user.keyboard("old work");
    await waitFor(() => expect(sessionOptions(dialog)).toEqual(["Old work"]));
    await user.click(within(dialog).getByRole("option", { name: /Old work/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const main = screen.getByRole("main", { name: "Main" });
    expect(within(main).getByText("Old work")).toBeTruthy();
  });
});

test("a session's connection shows by name, with its state only while it is not connected", async () => {
  const { user } = renderApp({ workspace: createWorkspace({}) });
  const dialog = await openPalette(user);
  await user.keyboard("OpenAPI");
  const option = await within(dialog).findByRole("option", { name: /Update OpenAPI spec/ });
  expect(option.textContent).toContain("api-gateway · build-linux, On build-linux, connected");
  expect(option.querySelector(".sr-only")?.textContent).toBe(", On build-linux, connected");
});
