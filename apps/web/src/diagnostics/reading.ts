import { useEffect, useEffectEvent, useState } from "react";
import {
  diagnosticsFeature,
  recordFeature,
  recordReceiverFeature,
  type DiagnosticsReport,
  type ReportRange,
} from "@whaleshark/protocol";
import { ready, type ConnectionStatus, type Outcome } from "../sessions";
import type { SettingsTarget } from "../settings";

/** How a computer stands to the question, before it is asked. */
export type Standing = "ask" | "off" | "away" | "too_old";

export function hasFeature(connection: ConnectionStatus, feature: string): boolean {
  if (connection.source === "sample") return true;
  const { state } = connection;
  return state.state === "connected" && state.features.includes(feature);
}

export function standingOf({ connection, settings }: SettingsTarget): Standing {
  if (connection.source === "server" && connection.tooOld) return "too_old";
  if (!ready(connection)) return "away";
  if (settings?.keepRecord === false) return "off";
  return hasFeature(connection, diagnosticsFeature) ? "ask" : "too_old";
}

export interface Reading {
  target: SettingsTarget;
  standing: Standing;
  /** Undefined until it has answered for the first time. */
  report: DiagnosticsReport | undefined;
  failure: string | undefined;
  /** Whether what is shown is of another time than the one chosen, which is on its way. */
  stale: boolean;
}

interface Answer {
  question: string;
  outcome: Outcome<DiagnosticsReport>;
}

const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

let connections = 0;
const connectionIds = new WeakMap<ConnectionStatus, number>();
function idOf(connection: ConnectionStatus): number {
  let id = connectionIds.get(connection);
  if (id === undefined) connectionIds.set(connection, (id = ++connections));
  return id;
}

/** Asks each computer by itself, so that what has arrived shows while a slow one still reads. */
export function useReadings(targets: readonly SettingsTarget[], range: ReportRange): Reading[] {
  const [answers, setAnswers] = useState<ReadonlyMap<string, Answer>>(new Map());
  const asked = targets.map((target) => ({
    target,
    standing: standingOf(target),
    key: target.machine ?? "",
    question: `${range} ${idOf(target.connection)}`,
  }));
  const wanted = JSON.stringify(
    asked.flatMap(({ standing, key, question }) => (standing === "ask" ? [[key, question]] : [])),
  );
  const ask = useEffectEvent((key: string) =>
    targets
      .find(({ machine }) => (machine ?? "") === key)!
      .source.diagnostics({
        range,
        zone: zone(),
      }),
  );
  useEffect(() => {
    let live = true;
    for (const [key, question] of JSON.parse(wanted) as [string, string][])
      void ask(key).then((outcome) => {
        if (live) setAnswers((now) => new Map(now).set(key, { question, outcome }));
      });
    return () => {
      live = false;
    };
  }, [wanted]);
  return asked.map(({ target, standing, key, question }) => {
    const answer = standing === "ask" ? answers.get(key) : undefined;
    const current = answer?.question === question;
    return {
      target,
      standing,
      report: answer?.outcome.ok ? answer.outcome.value : undefined,
      failure:
        current && !answer.outcome.ok && answer.outcome.failure.code !== "not_found"
          ? answer.outcome.failure.message
          : undefined,
      stale: standing === "ask" && !current,
    };
  });
}

export const canSend = ({ connection }: SettingsTarget) =>
  ready(connection) && hasFeature(connection, recordReceiverFeature);

export const canExport = ({ connection, settings }: SettingsTarget) =>
  ready(connection) && settings?.keepRecord !== false && hasFeature(connection, recordFeature);
