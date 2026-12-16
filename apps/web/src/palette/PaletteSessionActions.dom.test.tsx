import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { getLayout, toggleSidebar } from "../layout/layout";
import { createMockSource } from "../sessions/mock";
import type { Session } from "../sessions/model";
import { setAsksFirst } from "../settings/confirmations";
import { renderApp } from "../test/app";
import { project, session } from "../test/sessions";

afterEach(() => setAsksFirst("archive", true));

function start(sessions: Session[]) {
  const source = createMockSource({ projects: [project("p1", "whaleshark")], sessions });
  return {
    ...renderApp({ source }),
    source,
    archive: vi.spyOn(source, "archive"),
    unarchive: vi.spyOn(source, "unarchive"),
    snooze: vi.spyOn(source, "snooze"),
  };
}

async function openPalette(user: ReturnType<typeof renderApp>["user"]) {
  await user.keyboard("{Control>}k{/Control}");
  const dialog = await screen.findByRole("dialog", { name: "Command palette" });
  await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole("combobox")));
  return dialog;
}

const highlighted = () =>
  document.querySelector("[role=option][data-highlighted]")?.querySelector(".truncate")
    ?.textContent;

test("the command menu archives the open session, never preselected, with Undo in the sidebar", async () => {
  const { user, archive, unarchive } = start([session("a", { title: "Finished task" })]);
  await user.click(screen.getByRole("button", { name: /^Finished task,/ }));
  const dialog = await openPalette(user);
  const here = within(within(dialog).getByRole("group", { name: "This session" }))
    .getAllByRole("option")
    .map((option) => option.querySelector(".truncate")?.textContent);
  expect(here).toContain("Archive this session");
  await waitFor(() => expect(highlighted()).toBeTruthy());
  expect(highlighted()).not.toBe("Archive this session");
  act(() => toggleSidebar());
  expect(getLayout().state.sidebar).toBe(false);
  await user.keyboard("archive this");
  await waitFor(() => expect(highlighted()).toBe("Archive this session"));
  await user.keyboard("{Enter}");
  await waitFor(() => expect(archive).toHaveBeenCalledWith("a"));
  expect(getLayout().state.sidebar).toBe(true);
  expect(await screen.findByText("Session archived")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(unarchive).toHaveBeenCalledWith("a"));
});

test("the command menu asks before archiving a session with subagents, as the row menu does", async () => {
  const { user, archive } = start([
    session("a", { title: "Parent task" }),
    session("b", { title: "Child task", parent: "a" }),
  ]);
  await user.click(screen.getByRole("button", { name: /^Parent task,/ }));
  await openPalette(user);
  await user.keyboard("archive this{Enter}");
  const ask = await screen.findByRole("dialog", {
    name: "Archive this session and its subagents?",
  });
  expect(archive).not.toHaveBeenCalled();
  await user.click(within(ask).getByRole("button", { name: "Archive" }));
  await waitFor(() => expect(archive).toHaveBeenCalledWith("a"));
});

test("with that question turned off, the command menu archives a session with subagents at once", async () => {
  setAsksFirst("archive", false);
  const { user, archive } = start([
    session("a", { title: "Parent task" }),
    session("b", { title: "Child task", parent: "a" }),
  ]);
  await user.click(screen.getByRole("button", { name: /^Parent task,/ }));
  await openPalette(user);
  await user.keyboard("archive this{Enter}");
  await waitFor(() => expect(archive).toHaveBeenCalledWith("a"));
  expect(screen.queryByRole("dialog", { name: /subagents\?$/ })).toBeNull();
});

test("the command menu snoozes the open session for a chosen time, with Undo", async () => {
  const { user, snooze } = start([session("a", { title: "Later task" })]);
  await user.click(screen.getByRole("button", { name: /^Later task,/ }));
  await openPalette(user);
  await user.keyboard("snooze this{Enter}");
  await screen.findByRole("option", { name: /For 1 hour/ });
  const before = Date.now();
  await user.keyboard("1 hour{Enter}");
  await waitFor(() => expect(snooze).toHaveBeenCalledOnce());
  const [id, until] = snooze.mock.lastCall!;
  expect(id).toBe("a");
  expect(until).toBeGreaterThanOrEqual(before + 3_600_000);
  expect(until).toBeLessThan(before + 3_660_000);
  expect(await screen.findByText("Session snoozed")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
});
