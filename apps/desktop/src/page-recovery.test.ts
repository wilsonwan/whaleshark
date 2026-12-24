import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { mostRecoveries, recoverPage, recoveryPeriodMs, tellStopped } from "./page-recovery";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function start() {
  const reload = vi.fn();
  const giveUp = vi.fn();
  const webContents = Object.assign(new EventEmitter(), { reload });
  const window = { webContents, isDestroyed: vi.fn(() => false) };
  recoverPage(window, giveUp);
  const stop = (reason = "crashed") => {
    webContents.emit("render-process-gone", {}, { reason });
    vi.advanceTimersByTime(1);
  };
  return { reload, giveUp, window, stop };
}

test("a page whose process stops is loaded again", () => {
  const { reload, giveUp, stop } = start();
  stop();
  expect(reload).toHaveBeenCalledOnce();
  expect(giveUp).not.toHaveBeenCalled();
});

test("a page that ends as it should, or whose window is gone, is not loaded again", () => {
  const { reload, window, stop } = start();
  stop("clean-exit");
  window.isDestroyed.mockReturnValue(true);
  stop();
  expect(reload).not.toHaveBeenCalled();
});

test("a page that stops again and again is given up", () => {
  const { reload, giveUp, stop } = start();
  for (let stops = 0; stops <= mostRecoveries; stops++) stop();
  expect(reload).toHaveBeenCalledTimes(mostRecoveries);
  expect(giveUp).toHaveBeenCalledOnce();
});

test("stops far apart do not add up", () => {
  const { reload, giveUp, stop } = start();
  for (let stops = 0; stops <= mostRecoveries; stops++) {
    stop();
    vi.advanceTimersByTime(recoveryPeriodMs);
  }
  expect(reload).toHaveBeenCalledTimes(mostRecoveries + 1);
  expect(giveUp).not.toHaveBeenCalled();
});

test("the message replaces the blank window", async () => {
  const hide = vi.fn();
  const showMessageBox = vi.fn(async () => ({ response: 0, checkboxChecked: false }));
  await tellStopped({ showMessageBox }, { hide });
  expect(hide).toHaveBeenCalledBefore(showMessageBox);
  expect(showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ buttons: ["Close"] }));
});
