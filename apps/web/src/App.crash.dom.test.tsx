import { screen } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { renderApp } from "./test/app";

vi.mock("./palette/CommandPalette", () => ({
  CommandPalette: () => {
    throw new Error("The palette broke");
  },
}));

test("a part that throws while rendering shows a message with Reload instead of a blank window, and logs the error", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const reload = vi.fn();
  vi.spyOn(window, "location", "get").mockReturnValue(
    Object.assign(new URL(window.location.href), { reload }) as unknown as Location,
  );
  const { user } = renderApp();
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("Something went wrong");
  expect(alert.textContent).toContain("The palette broke");
  expect(
    errors.mock.calls.some(
      ([message, error]) =>
        String(message).startsWith("Whaleshark stopped after an error") &&
        error instanceof Error &&
        error.message === "The palette broke",
    ),
  ).toBe(true);
  await user.click(screen.getByRole("button", { name: "Reload" }));
  expect(reload).toHaveBeenCalledOnce();
  vi.restoreAllMocks();
});
