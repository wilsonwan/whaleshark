import { record } from "./index.ts";

const pulseMs = 250;
/** How long the event loop stands still before the record says so. */
export const stallMs = 250;
const gapMs = 2000;

/**
 * Looks four times a second whether the event loop came late, and whether the clock went on without
 * it. The function it returns stops it.
 */
export function startPulse(): () => void {
  let steady = record.steady();
  let time = Date.now();
  const timer = setInterval(() => {
    const steadyNow = record.steady();
    const timeNow = Date.now();
    const late = steadyNow - steady - pulseMs;
    const gap = timeNow - time - (steadyNow - steady);
    steady = steadyNow;
    time = timeNow;
    if (late >= stallMs)
      record.start("event_loop_stall", {}, { root: true, start: timeNow - late }).end();
    if (gap >= gapMs) record.event("clock_gap", { "whaleshark.gap": gap / 1000 });
    record.summarise();
  }, pulseMs);
  timer.unref();
  return () => clearInterval(timer);
}
