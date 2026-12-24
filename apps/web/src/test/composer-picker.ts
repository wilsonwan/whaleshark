import { screen, waitFor, within } from "@testing-library/react";
import type { renderApp } from "./app";

type User = ReturnType<typeof renderApp>["user"];

const named = { name: /^Agent and model, / };
const popup = { name: "Agent and model" };

export const queryPicker = () => screen.queryByRole<HTMLButtonElement>("button", named);
export const picker = () => screen.getByRole<HTMLButtonElement>("button", named);
/** Holds the agent, the model with its provider and the level, in that order. */
export const pickerName = () => picker().getAttribute("aria-label")!.replace(/\s+/g, " ").trim();

const pickerPopup = () => within(screen.getByRole("dialog", popup));

export async function openPicker(user: User) {
  if (!screen.queryByRole("dialog", popup)) await user.click(picker());
  return within(await screen.findByRole("dialog", popup));
}

export async function closePicker(user: User) {
  picker().focus();
  await user.keyboard("{Escape}");
  await waitFor(() => expectGone(popup.name));
}

function expectGone(name: string) {
  if (screen.queryByRole("dialog", { name })) throw new Error(`${name} is still open`);
}

/** The agent with this exact name, in the open picker. */
export const agentButton = (name: string) =>
  pickerPopup().getByRole<HTMLButtonElement>("button", { name });

export async function chooseAgent(user: User, name: string) {
  await openPicker(user);
  await user.click(agentButton(name));
}

/** The model rows of the open picker, as they read, without the provider headings. */
export const modelRows = () =>
  [
    ...screen
      .getByRole("dialog", popup)
      .querySelectorAll<HTMLButtonElement>("button[data-model-stop]:not([aria-expanded])"),
  ].map((row) => ({
    text: row.textContent.trim(),
    chosen: row.getAttribute("aria-pressed") === "true",
    disabled: row.disabled,
  }));

export async function chooseModel(user: User, name: string | RegExp) {
  const dialog = await openPicker(user);
  await user.click(await dialog.findByRole("button", { name }));
  await waitFor(() => expectGone(popup.name));
}

export const effortSlider = () => screen.queryByRole("slider", { name: "Effort" });
export const effort = () => effortSlider()?.getAttribute("aria-valuetext");

/** The mode the open picker names, or null when it has no permissions. */
export const shownMode = () =>
  document.querySelector("[data-permission-mode]")?.textContent ?? null;

export async function openModes(user: User) {
  const dialog = await openPicker(user);
  return within(
    await dialog.findByRole("group", { name: "Permission mode" }),
  ).getAllByRole<HTMLButtonElement>("button");
}

export const isRefused = (mode: HTMLElement) => mode.getAttribute("aria-disabled") === "true";

export async function chooseMode(user: User, name: string) {
  const found = (await openModes(user)).find((mode) => mode.ariaLabel?.startsWith(name + ":"));
  if (!found) throw new Error(`No mode ${name}`);
  await user.click(found);
}
