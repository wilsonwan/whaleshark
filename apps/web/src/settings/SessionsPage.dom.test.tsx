import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { createMockSource, sampleSettings, type MockSource } from "../sessions/mock";
import { failed, type Outcome } from "../sessions/project-actions";
import { openSettings } from "../shell/overlays";
import { deferred } from "../test/agents";
import { renderApp } from "../test/app";
import { project, session } from "../test/sessions";

async function openSessions(source: MockSource) {
  const rendered = renderApp({ source });
  act(() => openSettings("sessions"));
  const dialog = await screen.findByRole("dialog", { name: "Sessions" });
  const group = within(dialog).getByRole("region", { name: "New sessions" });
  return { ...rendered, dialog, group };
}

const mode = (group: HTMLElement) =>
  within(group).getByRole("combobox", { name: "Default permission mode" });

test("the default permission mode comes first, lists the four modes, and shows a choice once the source reports it", async () => {
  const source = createMockSource({
    projects: [],
    sessions: [],
    settings: { defaultPermissionMode: "accept-edits", defaultProjectTrust: "trusted" },
  });
  const real = source.updateSettings.bind(source);
  const update = vi.spyOn(source, "updateSettings");
  let release = () => {};
  update.mockImplementation(
    (change) =>
      new Promise((resolve) => {
        release = () => void real(change).then(resolve);
      }),
  );
  const { user, dialog, group } = await openSessions(source);
  expect(
    within(dialog)
      .getAllByRole("heading", { level: 3 })
      .map((heading) => heading.textContent),
  ).toEqual(["New sessions", "Composer", "When a limit stops a turn"]);
  expect(
    within(group).getByText(
      "New sessions start in this mode, or in the nearest mode their agent offers.",
    ),
  ).toBeTruthy();
  expect(within(group).queryByText(/to change this setting/)).toBeNull();
  expect(dialog.textContent).toContain("Applies to this server");
  expect(mode(group).textContent).toBe("Accept edits");
  await user.click(mode(group));
  await screen.findByRole("listbox");
  expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
    "Ask for everything",
    "Accept edits",
    "Auto",
    "Full access",
  ]);
  await user.click(screen.getByRole("option", { name: "Auto" }));
  expect(update).toHaveBeenCalledWith({ defaultPermissionMode: "auto" });
  expect(mode(group).hasAttribute("disabled")).toBe(true);
  expect(mode(group).textContent).toBe("Accept edits");
  await act(async () => release());
  await waitFor(() => expect(mode(group).textContent).toBe("Auto"));
  expect(mode(group).hasAttribute("disabled")).toBe(false);
  act(() => source.put({ settings: { ...sampleSettings, defaultPermissionMode: "plan" } }));
  expect(mode(group).textContent).toBe("plan");
});

test("without settings from the source, the defaults on Sessions and Projects are disabled with a line", async () => {
  const source = createMockSource({ projects: [], sessions: [], settings: null });
  const { user, group } = await openSessions(source);
  expect(mode(group).hasAttribute("disabled")).toBe(true);
  expect(
    within(group).getAllByText("Update the server on this server to change this setting."),
  ).toHaveLength(1);
  await user.click(screen.getByRole("button", { name: "Projects" }));
  const projects = await screen.findByRole("dialog", { name: "Projects" });
  const trustGroup = within(projects).getByRole("region", { name: "New projects" });
  expect(
    within(trustGroup)
      .getByRole("combobox", { name: "Default project trust" })
      .hasAttribute("disabled"),
  ).toBe(true);
  expect(
    within(trustGroup).getByText("Update the server on this server to change this setting."),
  ).toBeTruthy();
});

test("the limit switches and Suggest next prompt each save on their own, and a failed write shows", async () => {
  const source = createMockSource({ projects: [project("p1")], sessions: [session("abc")] });
  const pending = deferred<Outcome<void>>();
  const write = vi.spyOn(source, "updateSettings").mockReturnValueOnce(pending.promise);
  const { user } = renderApp({ source });
  await act(async () => openSettings("sessions"));
  const page = within(screen.getByRole("dialog", { name: "Sessions" }));
  expect(page.getByRole("heading", { name: "When a limit stops a turn" })).toBeTruthy();
  const continuation = page.getByRole("switch", { name: "Continue after the limit resets" });
  const snooze = page.getByRole("switch", { name: "Snooze until the limit resets" });
  expect(continuation.getAttribute("aria-checked")).toBe("false");
  await user.click(continuation);
  expect(continuation.getAttribute("aria-disabled")).toBe("true");
  await user.click(snooze);
  expect(snooze.getAttribute("aria-checked")).toBe("true");
  expect(write.mock.calls).toEqual([[{ continueAfterLimit: true }], [{ snoozeUntilLimit: true }]]);
  await act(async () => pending.resolve(failed("Write failed")));
  expect(page.getByText("Write failed")).toBeTruthy();
  await user.click(continuation);
  expect(continuation.getAttribute("aria-checked")).toBe("true");
  expect(page.queryByText("Write failed")).toBeNull();
  expect(page.getByRole("heading", { name: "Composer" })).toBeTruthy();
  const suggest = page.getByRole("switch", { name: "Suggest next prompt" });
  expect(suggest.getAttribute("aria-checked")).toBe("true");
  expect(page.getByText(/each suggestion counts toward usage/u)).toBeTruthy();
  expect(page.getByText(/for Codex each one is an extra small request/u)).toBeTruthy();
  await user.click(suggest);
  expect(write).toHaveBeenLastCalledWith({ promptSuggestions: false });
});
