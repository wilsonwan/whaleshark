import { afterEach, expect, test, vi } from "vite-plus/test";
import { revealSetting, settingNameMark } from "./reveal";

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

function page() {
  const container = document.createElement("div");
  const elsewhere = document.createElement("input");
  document.body.append(container, elsewhere);
  const addRow = () => {
    const row = document.createElement("div");
    row.setAttribute(settingNameMark, "Theme");
    const button = document.createElement("button");
    row.append(button);
    container.append(row);
    return button;
  };
  return { container, elsewhere, addRow };
}

test("a setting found before its page shows takes the focus once its row appears", () => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "setTimeout"] });
  const { container, addRow } = page();
  const stop = revealSetting(() => container, "Theme");
  const button = addRow();
  vi.advanceTimersToNextFrame();
  expect(document.activeElement).toBe(button);
  stop();
});

test("someone who started typing elsewhere meanwhile keeps the focus", () => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "setTimeout"] });
  const { container, elsewhere, addRow } = page();
  const stop = revealSetting(() => container, "Theme");
  elsewhere.focus();
  addRow();
  vi.advanceTimersToNextFrame();
  expect(document.activeElement).toBe(elsewhere);
  stop();
});
