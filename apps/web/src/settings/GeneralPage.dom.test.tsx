import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import { createMockSource, type MockSource } from "../sessions/mock";
import { failed } from "../sessions/project-actions";
import { renderApp } from "../test/app";

async function openGeneral(source: MockSource) {
  const rendered = renderApp({ source });
  await rendered.user.click(screen.getByRole("button", { name: "Settings" }));
  const dialog = await screen.findByRole("dialog", { name: "General" });
  const group = within(dialog).getByRole("region", { name: "Security and session defaults" });
  return { ...rendered, dialog, group };
}

const mode = (group: HTMLElement) =>
  within(group).getByRole("combobox", { name: "Default permission mode" });
const trust = (group: HTMLElement) =>
  within(group).getByRole("combobox", { name: "Default project trust" });

describe("the security and session defaults", () => {
  test("come after the existing groups, with their rows and descriptions", async () => {
    const source = createMockSource({ projects: [], sessions: [] });
    const { dialog, group } = await openGeneral(source);
    const titles = within(dialog)
      .getAllByRole("heading", { level: 3 })
      .map((heading) => heading.textContent);
    expect(titles).toEqual(["Appearance", "Security and session defaults", "Worktrees", "Updates"]);
    expect(
      within(group).getByText(
        "New sessions start in this mode, or in the nearest mode their agent offers.",
      ),
    ).toBeTruthy();
    expect(within(group).getByText("What a newly added project starts with.")).toBeTruthy();
    expect(within(group).queryByText("Connect to the machine to change these.")).toBeNull();
  });

  test("show the source's settings, and list the four modes and the three trusts", async () => {
    const source = createMockSource({
      projects: [],
      sessions: [],
      settings: { defaultPermissionMode: "accept-edits", defaultProjectTrust: "trusted" },
    });
    const { user, group } = await openGeneral(source);
    expect(mode(group).textContent).toBe("Accept edits");
    expect(trust(group).textContent).toBe("Trusted");
    await user.click(mode(group));
    await screen.findByRole("listbox");
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Ask for everything",
      "Accept edits",
      "Auto",
      "Full access",
    ]);
    await user.keyboard("{Escape}");
    await user.click(trust(group));
    await screen.findByRole("listbox");
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Ask first",
      "Trusted",
      "Not trusted",
    ]);
  });

  test("show a default mode the app does not know by its id", async () => {
    const source = createMockSource({
      projects: [],
      sessions: [],
      settings: { defaultPermissionMode: "plan", defaultProjectTrust: "ask" },
    });
    const { group } = await openGeneral(source);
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
    const { user, group } = await openGeneral(source);
    await user.click(mode(group));
    await user.click(await screen.findByRole("option", { name: "Auto" }));
    expect(update).toHaveBeenCalledWith({ defaultPermissionMode: "auto" });
    expect(mode(group).hasAttribute("disabled")).toBe(true);
    expect(mode(group).textContent).toBe("Full access");
    expect(trust(group).hasAttribute("disabled")).toBe(false);
    await act(async () => release());
    await waitFor(() => expect(mode(group).textContent).toBe("Auto"));
    expect(mode(group).hasAttribute("disabled")).toBe(false);

    await user.click(trust(group));
    await user.click(await screen.findByRole("option", { name: "Not trusted" }));
    expect(update).toHaveBeenLastCalledWith({ defaultProjectTrust: "untrusted" });
    await act(async () => release());
    await waitFor(() => expect(trust(group).textContent).toBe("Not trusted"));
  });

  test("a failure shows below the row, announced, and the value stays", async () => {
    const source = createMockSource({ projects: [], sessions: [] });
    vi.spyOn(source, "updateSettings").mockResolvedValue(failed("The server refused."));
    const { user, group } = await openGeneral(source);
    await user.click(trust(group));
    await user.click(await screen.findByRole("option", { name: "Trusted" }));
    expect((await within(group).findByRole("alert")).textContent).toBe("The server refused.");
    expect(trust(group).textContent).toBe("Ask first");
    expect(trust(group).hasAttribute("disabled")).toBe(false);
  });

  test("are disabled with a line when the source has no settings", async () => {
    const source = createMockSource({ projects: [], sessions: [], settings: null });
    const { group } = await openGeneral(source);
    expect(mode(group).hasAttribute("disabled")).toBe(true);
    expect(trust(group).hasAttribute("disabled")).toBe(true);
    expect(within(group).getByText("Connect to the machine to change these.")).toBeTruthy();
  });
});

test.each([true, false])("General explains the sandbox only when off (%s)", async (sandboxOff) => {
  const { user } = renderApp({
    source: createMockSource({ projects: [], sessions: [] }),
    desktop: { app: { version: "1.0.0" }, sandboxOff },
  });
  await user.click(screen.getByRole("button", { name: "Settings" }));
  const dialog = await screen.findByRole("dialog", { name: "General" });
  const line = within(dialog).queryByText(/sandbox/i);
  if (sandboxOff)
    expect(line?.textContent).toBe(
      "Chromium’s sandbox is off because this system blocks user namespaces.",
    );
  else expect(line).toBeNull();
});
