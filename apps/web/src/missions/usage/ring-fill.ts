import { contextLevel, contextPercent, ringShare } from "../../agent-line/context";
import { plainText } from "../../git";
import type { ContextFigure } from "../../sessions";
import { windowName } from "../../usage/dashboard";
import { usable } from "../../usage/LimitStop";
import { isLow, type TightestLimit } from "../../usage/tightest";

function resets(time: number | null, now: number) {
  if (!usable(time)) return "";
  const date = new Date(time);
  const at = date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const today = new Date(now);
  if (date.toDateString() === today.toDateString()) return `, resets at ${at}`;
  today.setDate(today.getDate() + 1);
  if (date.toDateString() === today.toDateString()) return `, resets tomorrow at ${at}`;
  today.setDate(today.getDate() + 6);
  const day = date.toLocaleDateString(
    "en-GB",
    date < today ? { weekday: "long" } : { day: "numeric", month: "long" },
  );
  return `, resets on ${day} at ${at}`;
}

export const percentUsed = (left: number) => Math.round((100 - left) * 10) / 10;

export function ringFill(limit: TightestLimit | null, context: ContextFigure | null, now: number) {
  const full = context !== null && contextLevel(context) === "danger";
  const percent = contextPercent(context);
  const words = percent === null ? "Usage" : `Context: ${percent}% used`;
  if (!limit?.tightest) return { share: ringShare(context), warns: full, words };
  const { window, left } = limit.tightest;
  const used = percentUsed(left);
  const name = plainText(windowName(limit.agent, window));
  return {
    share: Math.min(1, Math.max(0, used / 100)),
    warns: isLow(left) || full,
    words: `${name}: ${used}% used${resets(window.resetsAt, now)}${full ? ". " + words : ""}`,
  };
}
