import type { ContextFigure } from "../sessions/model";

/** From this share of the context used, in whole percent, the ring warns, and then shows danger. */
export const warnFromPercent = 75;
export const dangerFromPercent = 90;

export type ContextLevel = "normal" | "warning" | "danger";

/** The share of the limit used, in whole percent. It passes 100 when `used` passes `limit`. */
export function contextPercent(context: ContextFigure | null): number | null {
  if (!context || context.limit <= 0) return null;
  return Math.max(0, Math.round((context.used / context.limit) * 100));
}

export function contextLevel(percent: number): ContextLevel {
  if (percent >= dangerFromPercent) return "danger";
  if (percent >= warnFromPercent) return "warning";
  return "normal";
}

/** How much of the ring is filled, from 0 to 1. */
export function ringShare(context: ContextFigure | null): number {
  if (!context || context.limit <= 0) return 0;
  return Math.min(1, Math.max(0, context.used / context.limit));
}
