import { chosenModel, defaultModel } from "../agent-line";
import type { AgentLimits, LimitWindow } from "@whaleshark/protocol";
import { useEffect, useState } from "react";
import { useCapabilities, useModelList } from "../new-session";
import {
  ready,
  useConnection,
  useFromSource,
  useSource,
  type Session,
  type SessionSource,
} from "../sessions";
import { limitRefreshDelay } from "./dashboard";

const everyModel = "all models";
const lowBelowPercent = 15;

const letters = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/gu, "");

/** Whether so little of a limit is left, in percent, that it deserves a warning. */
export const isLow = (left: number) => left < lowBelowPercent;

/** What is left of a window, in percent with one decimal. */
export const leftOf = (window: LimitWindow) =>
  window.percentUsed === null ? null : Math.round((100 - window.percentUsed) * 10) / 10;

export function currentLeft(window: LimitWindow, now: number) {
  return window.resetsAt !== null && window.resetsAt <= now ? null : leftOf(window);
}

/**
  The window with the least left among those that count for the model. A window for another model
  does not count, nor one that reset since it was read.
*/
export function tightestWindow(windows: readonly LimitWindow[], model: string | null, now: number) {
  let tightest: { window: LimitWindow; left: number } | null = null;
  for (const window of windows) {
    const { scope } = window;
    const left = currentLeft(window, now);
    if (left === null) continue;
    const counts =
      scope === null ||
      scope.toLowerCase() === everyModel ||
      (model !== null && letters(model).includes(letters(scope)));
    if (counts && (!tightest || left < tightest.left)) tightest = { window, left };
  }
  return tightest;
}

const readings = new WeakMap<SessionSource, readonly AgentLimits[]>();

export interface TightestLimit {
  tightest: ReturnType<typeof tightestWindow>;
  windows: readonly LimitWindow[];
  agent: string;
  plan: string | null;
}

/**
  The agent’s windows with the tightest one that has a known percentage, if any, and otherwise
  whether nobody has said yet that the limits may be read.
*/
export function useSessionLimits(session: Session): {
  limit: TightestLimit | null;
  isUnanswered: boolean;
} {
  const source = useSource();
  const connected = ready(useConnection());
  const { limits: hasLimits } = useCapabilities(source, session.agent);
  const { list } = useModelList(source, session.agent, false);
  const model = chosenModel(session.agent, session.model) ?? defaultModel(list)?.id ?? null;
  const answer = useFromSource((state) => state?.settings?.usageSources?.[session.agent]);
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
  }, [source, hasLimits, connected, answer]);
  const none = { limit: null, isUnanswered: false };
  if (!hasLimits) return none;
  const agents = held?.source === source ? held.agents : readings.get(source);
  const entry = agents?.find(({ agent }) => agent === session.agent);
  if (!entry) return none;
  const windows = entry.limits?.windows ?? [];
  if (!windows.length)
    return { ...none, isUnanswered: entry.choice === "open" && answer === undefined };
  return {
    limit: {
      tightest: tightestWindow(windows, model, Date.now()),
      windows,
      agent: entry.agent,
      plan: entry.limits?.plan ?? null,
    },
    isUnanswered: false,
  };
}
