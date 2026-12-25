import userEvent from "@testing-library/user-event";
import { onTestFinished, vi } from "vite-plus/test";
import { fakeTurn, timersAreFake } from "./fake-turn";
import { restoreRealTimers } from "./timers";

/** Testing Library moves a fake clock by itself only where it finds this part of Jest. */
const jestClock = { advanceTimersByTime: (ms: number) => void vi.advanceTimersByTime(ms) };

/** A user whose pauses between actions also pass on a fake clock. */
export const setupUser = () =>
  userEvent.setup({ advanceTimers: (ms) => (timersAreFake() ? fakeTurn(ms) : undefined) });

/**
  Puts the test on a clock that moves only while the test waits, so that `waitFor` and `findBy…`
  let the page's own waits pass at once and have the same time on a busy computer. Work that runs
  outside the page's timers, such as loading a module, must be done before.
*/
export function useFastClock() {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "Date",
      "performance",
    ],
  });
  vi.stubGlobal("jest", jestClock);
  onTestFinished(() => {
    restoreRealTimers();
    vi.stubGlobal("jest", undefined);
  });
}
