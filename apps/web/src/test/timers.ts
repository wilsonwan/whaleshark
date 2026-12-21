import { act } from "@testing-library/react";
import { vi } from "vite-plus/test";

/** jsdom runs each animation frame from a `setTimeout` of one sixtieth of a second. */
const frameMs = Math.ceil(1000 / 60);

const settlingFrames = 8;

/**
  Returns to real timers. While anything waits on the fake clock, up to eight frames pass first,
  inside `act`, so that a frame requested by the frame before it also runs. A jsdom frame left
  on a fake clock never runs, and jsdom then schedules no later frame in the same file.
*/
export function restoreRealTimers() {
  if (vi.isFakeTimers()) {
    for (let frame = 0; frame < settlingFrames && vi.getTimerCount() > 0; frame += 1) {
      act(() => void vi.advanceTimersByTime(frameMs));
    }
  }
  vi.useRealTimers();
}
