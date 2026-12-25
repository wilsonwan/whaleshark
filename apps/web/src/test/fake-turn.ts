import { vi } from "vite-plus/test";

/** Whether `setTimeout` waits for a test to move the clock, told as Testing Library tells it. */
export const timersAreFake = () => Object.hasOwn(setTimeout, "clock");

/** Moves a fake clock on, and then gives the page the turn that it has after a real wait. */
export async function fakeTurn(ms = 0) {
  vi.advanceTimersByTime(ms);
  await new Promise(setImmediate);
}
