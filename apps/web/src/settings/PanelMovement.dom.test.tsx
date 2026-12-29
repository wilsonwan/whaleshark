import { act, fireEvent, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { readSavedSetting, writeSavedSetting } from "../saved-settings";
import { openSettings } from "../shell";
import { renderApp } from "../test/app";
import { useFastClock } from "../test/fast-clock";
import { initAppearance } from "../theme";

const lessMovementLine = "This system asks for less movement, so panels do not move.";

function stubLessMovement(asks: boolean) {
  const listeners = new Set<() => void>();
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      return asks && query === "(prefers-reduced-motion: reduce)";
    },
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  }));
  return (next: boolean) =>
    act(() => {
      asks = next;
      for (const listener of listeners) listener();
    });
}

function openLook() {
  initAppearance();
  const app = renderApp();
  act(() => openSettings("general"));
  const look = within(screen.getByRole("region", { name: "Look" }));
  const slider = look.getByRole<HTMLInputElement>("slider", { name: "Panel movement" });
  const example = look.getByRole("button", { name: "Try panel movement" });
  const pane = () => example.querySelector<HTMLElement>("[data-example-pane]")!.dataset.examplePane;
  /** Does what the browser does for an arrow key: jsdom leaves a range alone. */
  const arrow = (steps: number) => {
    slider.focus();
    if (steps > 0) slider.stepUp(steps);
    else slider.stepDown(-steps);
    const value = slider.value;
    fireEvent.change(slider, { target: { value } });
  };
  const reset = () => look.queryByRole("button", { name: "Panel movement: reset" });
  return { ...app, look, slider, example, pane, arrow, reset };
}

const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const motion = () => document.documentElement.style.getPropertyValue("--motion-panel");

test("the slider goes from none to 400 ms in steps of 10, and says its value in words", () => {
  const { look, slider, arrow } = openLook();
  expect([slider.type, slider.min, slider.max, slider.value]).toEqual(["range", "0", "400", "190"]);
  look.getByText("190 ms");
  expect(slider.getAttribute("aria-valuetext")).toBe("190 milliseconds");
  arrow(1);
  expect(readSavedSetting("panels.duration")).toBe(200);
  look.getByText("200 ms");
  expect(motion()).toBe("200ms");
  arrow(-40);
  expect(readSavedSetting("panels.duration")).toBe(0);
  look.getByText("None");
  expect(slider.getAttribute("aria-valuetext")).toBe("No movement");
  arrow(40);
  look.getByText("400 ms");
  expect(slider.getAttribute("aria-valuetext")).toBe("400 milliseconds");
});

test("Reset is there only for another value than 190, and leaves the focus on the slider", async () => {
  const { user, slider, arrow, reset } = openLook();
  expect(reset()).toBeNull();
  arrow(3);
  await user.click(reset()!);
  expect(readSavedSetting("panels.duration")).toBe(190);
  expect(slider.value).toBe("190");
  expect(document.activeElement).toBe(slider);
  expect(reset()).toBeNull();
});

test("the example moves once when the slider rests, on each press, and never by itself", async () => {
  const { user, example, pane, arrow } = openLook();
  useFastClock();
  expect(pane()).toBe("open");
  act(() => writeSavedSetting("panels.duration", 100));
  pass(1000);
  expect(pane()).toBe("open");
  arrow(1);
  pass(150);
  arrow(1);
  pass(150);
  expect(pane()).toBe("open");
  pass(100);
  expect(pane()).toBe("closed");
  pass(2000);
  expect(pane()).toBe("closed");
  await user.click(example);
  expect(pane()).toBe("open");
  await user.click(example);
  expect(pane()).toBe("closed");
});

test("the row says while the system asks for less movement, and the slider then changes only its value", () => {
  const ask = stubLessMovement(false);
  const { look, pane, arrow } = openLook();
  useFastClock();
  const line = () => look.queryByText(lessMovementLine);
  expect(line()).toBeNull();
  ask(true);
  expect(line()).toBeTruthy();
  arrow(5);
  pass(1000);
  expect(readSavedSetting("panels.duration")).toBe(240);
  expect(pane()).toBe("open");
  ask(false);
  pass(1000);
  expect(line()).toBeNull();
  expect(pane()).toBe("open");
});

test.each(["panel movement", "animation", "motion", "speed", "slow", "fast", "transition sidebar"])(
  "%s finds it in the search of Settings",
  async (words) => {
    const { user } = openLook();
    await user.type(screen.getByRole("searchbox", { name: "Search settings" }), words);
    await screen.findByRole("button", { name: "Panel movement" });
  },
);
