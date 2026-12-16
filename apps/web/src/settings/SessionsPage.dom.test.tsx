import { act, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { createMockSource } from "../sessions/mock";
import { failed, type Outcome } from "../sessions/project-actions";
import { openSettings } from "../shell/overlays";
import { deferred } from "../test/agents";
import { renderApp } from "../test/app";
import { project, session } from "../test/sessions";

test("Sessions holds the limit switches, saves each on its own and shows a failed write", async () => {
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
});

test("Sessions holds Suggest next prompt, on by default, which says suggestions can count toward usage", async () => {
  const source = createMockSource({ projects: [project("p1")], sessions: [session("abc")] });
  const write = vi.spyOn(source, "updateSettings");
  const { user } = renderApp({ source });
  await act(async () => openSettings("sessions"));
  const page = within(screen.getByRole("dialog", { name: "Sessions" }));
  expect(page.getByRole("heading", { name: "Composer" })).toBeTruthy();
  const suggest = page.getByRole("switch", { name: "Suggest next prompt" });
  expect(suggest.getAttribute("aria-checked")).toBe("true");
  expect(page.getByText(/each suggestion counts toward usage/u)).toBeTruthy();
  expect(page.getByText(/for Codex each one is an extra small request/u)).toBeTruthy();
  await user.click(suggest);
  expect(write.mock.calls).toEqual([[{ promptSuggestions: false }]]);
});
