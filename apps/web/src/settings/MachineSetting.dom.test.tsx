import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import { createMockSource, type MockSource } from "../sessions/mock";
import { failed } from "../sessions/project-actions";
import { openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";

async function openSessions(source: MockSource) {
  const rendered = renderApp({ source });
  act(() => openSettings("sessions"));
  const dialog = await screen.findByRole("dialog", { name: "Sessions" });
  const group = within(dialog).getByRole("region", { name: "New sessions" });
  return { ...rendered, dialog, group };
}

async function openProjects(source: MockSource) {
  const rendered = renderApp({ source });
  act(() => openSettings("projects"));
  const dialog = await screen.findByRole("dialog", { name: "Projects" });
  const group = within(dialog).getByRole("region", { name: "New projects" });
  return { ...rendered, dialog, group };
}

const mode = (group: HTMLElement) =>
  within(group).getByRole("combobox", { name: "Default permission mode" });
const trust = (group: HTMLElement) =>
  within(group).getByRole("combobox", { name: "Default project trust" });
const caption = "Applies to this server";

describe("the default permission mode, under Sessions", () => {
  test("is the first section, with its description and the machine caption", async () => {
    const source = createMockSource({ projects: [], sessions: [] });
    const { dialog, group } = await openSessions(source);
    const titles = within(dialog)
      .getAllByRole("heading", { level: 3 })
      .map((heading) => heading.textContent);
    expect(titles).toEqual(["New sessions", "Composer", "When a limit stops a turn"]);
    expect(
      within(group).getByText(
        "New sessions start in this mode, or in the nearest mode their agent offers.",
      ),
    ).toBeTruthy();
    expect(within(group).queryByText(/to change this setting/)).toBeNull();
    expect(dialog.textContent).toContain(caption);
  });

  test("shows the source's setting and lists the four modes", async () => {
    const source = createMockSource({
      projects: [],
      sessions: [],
      settings: { defaultPermissionMode: "accept-edits", defaultProjectTrust: "trusted" },
    });
    const { user, group } = await openSessions(source);
    expect(mode(group).textContent).toBe("Accept edits");
    await user.click(mode(group));
    await screen.findByRole("listbox");
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Ask for everything",
      "Accept edits",
      "Auto",
      "Full access",
    ]);
  });

  test("shows a default mode the app does not know by its id", async () => {
    const source = createMockSource({
      projects: [],
      sessions: [],
      settings: { defaultPermissionMode: "plan", defaultProjectTrust: "ask" },
    });
    const { group } = await openSessions(source);
    expect(mode(group).textContent).toBe("plan");
  });

  test("choosing a value calls the action with that one setting, and shows it once the source reports it", async () => {
    const source = createMockSource({ projects: [], sessions: [] });
    const real = source.updateSettings.bind(source);
    const update = vi.spyOn(source, "updateSettings");
    let release = () => {};
    update.mockImplementation(
      (change) =>
        new Promise((resolve) => {
          release = () => void real(change).then(resolve);
        }),
    );
    const { user, group } = await openSessions(source);
    await user.click(mode(group));
    await user.click(await screen.findByRole("option", { name: "Auto" }));
    expect(update).toHaveBeenCalledWith({ defaultPermissionMode: "auto" });
    expect(mode(group).hasAttribute("disabled")).toBe(true);
    expect(mode(group).textContent).toBe("Full access");
    await act(async () => release());
    await waitFor(() => expect(mode(group).textContent).toBe("Auto"));
    expect(mode(group).hasAttribute("disabled")).toBe(false);
  });

  test("is disabled with a line when the source has no settings", async () => {
    const source = createMockSource({ projects: [], sessions: [], settings: null });
    const { group } = await openSessions(source);
    expect(mode(group).hasAttribute("disabled")).toBe(true);
    expect(
      within(group).getAllByText("Update the server on this server to change this setting."),
    ).toHaveLength(1);
  });
});

describe("the default project trust, under Projects", () => {
  test("sits above the list with its description and the machine caption", async () => {
    const source = createMockSource({ projects: [], sessions: [] });
    const { dialog, group } = await openProjects(source);
    expect(within(group).getByText("What a newly added project starts with.")).toBeTruthy();
    expect(dialog.textContent).toContain(caption);
  });

  test("shows the source's setting, lists the three trusts and saves a choice", async () => {
    const source = createMockSource({
      projects: [],
      sessions: [],
      settings: { defaultPermissionMode: "accept-edits", defaultProjectTrust: "trusted" },
    });
    const update = vi.spyOn(source, "updateSettings");
    const { user, group } = await openProjects(source);
    expect(trust(group).textContent).toBe("Trusted");
    await user.click(trust(group));
    await screen.findByRole("listbox");
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Ask first",
      "Trusted",
      "Not trusted",
    ]);
    await user.click(screen.getByRole("option", { name: "Not trusted" }));
    expect(update).toHaveBeenLastCalledWith({ defaultProjectTrust: "untrusted" });
    await waitFor(() => expect(trust(group).textContent).toBe("Not trusted"));
  });

  test("a failure shows below the row, announced, and the value stays", async () => {
    const source = createMockSource({ projects: [], sessions: [] });
    vi.spyOn(source, "updateSettings").mockResolvedValue(failed("The server refused."));
    const { user, group } = await openProjects(source);
    await user.click(trust(group));
    await user.click(await screen.findByRole("option", { name: "Trusted" }));
    expect((await within(group).findByRole("alert")).textContent).toBe("The server refused.");
    expect(trust(group).textContent).toBe("Ask first");
    expect(trust(group).hasAttribute("disabled")).toBe(false);
  });

  test("is disabled with a line when the source has no settings", async () => {
    const source = createMockSource({ projects: [], sessions: [], settings: null });
    const { group } = await openProjects(source);
    expect(trust(group).hasAttribute("disabled")).toBe(true);
    expect(
      within(group).getByText("Update the server on this server to change this setting."),
    ).toBeTruthy();
  });
});
