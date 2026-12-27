import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { followSize } from "./shown-size";

test("a size is told at once, then only when it has settled, in pixels of the display", () => {
  vi.useFakeTimers();
  let changed = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(tell: () => void) {
        changed = tell;
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("devicePixelRatio", 1.5);
  onTestFinished(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const element = document.createElement("canvas");
  let width = 0;
  element.getBoundingClientRect = () => new DOMRect(0, 0, width, width / 2);
  const settled = vi.fn();
  const stop = followSize(window, element, settled);
  expect(settled).not.toHaveBeenCalled();
  const resize = (to: number) => {
    width = to;
    changed();
  };
  resize(400);
  expect(settled.mock.calls).toEqual([[600, 300]]);
  for (const to of [420, 440, 460]) {
    resize(to);
    vi.advanceTimersByTime(200);
  }
  expect(settled).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(300);
  expect(settled.mock.calls.slice(1)).toEqual([[690, 345]]);
  resize(0);
  vi.advanceTimersByTime(300);
  resize(480);
  stop();
  vi.advanceTimersByTime(300);
  expect(settled).toHaveBeenCalledTimes(2);
});
