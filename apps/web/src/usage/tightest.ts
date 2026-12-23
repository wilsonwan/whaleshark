import type { AgentLimits, LimitWindow } from "@whaleshark/protocol";
import { useEffect, useState } from "react";
import { useCapabilities } from "../new-session";
import { ready, useConnection, useSource, type Session, type SessionSource } from "../sessions";
import { limitRefreshDelay } from "./dashboard";

const everyModel = "all models";
const lowBelowPercent = 15;

const letters = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/gu, "");

/** Whether so little of a limit is left, in percent, that it deserves a warning. */
export const isLow = (left: number) => left < lowBelowPercent;

/** What is left of a window, in percent with one decimal. */
export const leftOf = (window: LimitWindow) =>
  window.percentUsed === null ? null : Math.round((100 - window.percentUsed) * 10) / 10;

/**
  The window with the least left among those that count for the model. A window for another model
  does not count, nor one that reset since it was read.
*/
export function tightestWindow(windows: readonly LimitWindow[], model: string | null, now: number) {
  let tightest: { window: LimitWindow; left: number } | null = null;
  for (const window of windows) {
    const { scope, resetsAt } = window;
    const left = leftOf(window);
    if (left === null || (resetsAt !== null && resetsAt <= now)) continue;
    const counts =
      scope === null ||
      scope.toLowerCase() === everyModel ||
      (model !== null && letters(model).includes(letters(scope)));
    if (counts && (!tightest || left < tightest.left)) tightest = { window, left };
  }
  return tightest;
}

const readings = new WeakMap<SessionSource, readonly AgentLimits[]>();

/** What is left of the tightest limit of a session's agent, or null when it is not known. */
export function useTightestLimit(session: Session) {
  const source = useSource();
  const connected = ready(useConnection());
  const { limits: hasLimits } = useCapabilities(source, session.agent);
  const [held, setHeld] = useState<{ source: SessionSource; agents: readonly AgentLimits[] }>();
  useEffect(() => {
    if (!hasLimits || !connected) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const read = () =>
      void source.usageLimits({}).then((outcome) => {
        if (!live) return;
        const agents = outcome.ok ? outcome.value.agents : (readings.get(source) ?? []);
        readings.set(source, agents);
        setHeld({ source, agents });
        const shown = agents.map((entry) => ({ entry, machine: "", name: "" }));
        timer = setTimeout(read, limitRefreshDelay(shown, Date.now()));
      });
    read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [source, hasLimits, connected]);
  if (!hasLimits) return null;
  const agents = held?.source === source ? held.agents : readings.get(source);
  const entry = agents?.find(({ agent }) => agent === session.agent);
  return entry?.limits ? tightestWindow(entry.limits.windows, session.model, Date.now()) : null;
}
