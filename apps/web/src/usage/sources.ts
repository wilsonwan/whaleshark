import type { UsageSource } from "@whaleshark/protocol";
import { useEffect, useMemo, useRef, useState } from "react";
import { useAgentList } from "../new-session";
import type { MachineSettings, SessionSource } from "../sessions";

export interface SourcesAnswer {
  connection: number;
  /** Null when the computer did not say. */
  sources: readonly UsageSource[] | null;
}

const kept = new WeakMap<SessionSource, SourcesAnswer>();

/** What a source's computer said last on this connection. */
export function keptSources(source: SessionSource, connection: number | undefined) {
  const answer = kept.get(source);
  return answer?.connection === connection ? answer : undefined;
}

/**
 * What a computer could read outside Whaleshark. It is asked again with a new `again`, on a new
 * connection and when its agents or their names change. Undefined until it answers, or without a `connection`.
 */
export function useUsageSources(
  source: SessionSource,
  connection: number | undefined,
  settings: MachineSettings | null | undefined,
  again = 0,
): SourcesAnswer | undefined {
  const { list } = useAgentList(source);
  const installed =
    list.status === "listed"
      ? JSON.stringify(
          list.agents.filter(({ state }) => state !== "missing").map(({ id, name }) => [id, name]),
        )
      : undefined;
  const off = useMemo(
    () =>
      Object.entries(settings?.agentPreferences ?? {})
        .filter(([, preference]) => preference.off)
        .map(([agent]) => agent)
        .join(" "),
    [settings?.agentPreferences],
  );
  const [, setRead] = useState<SourcesAnswer>();
  const asked = connection !== undefined && settings?.usageSources !== undefined;
  const last = useRef<{ installed?: string; changes: number }>({ changes: 0 });
  if (installed !== undefined && installed !== last.current.installed) {
    const isFirst = last.current.installed === undefined;
    last.current = { installed, changes: last.current.changes + (isFirst ? 0 : 1) };
  }
  const { changes } = last.current;
  const [ended, countEnded] = useState(0);
  useEffect(() => {
    if (!asked) return;
    return source.subscribeSetup((event) => {
      if (event.name === "agents.setupChanged" && event.data.run.state !== "running")
        countEnded((n) => n + 1);
    });
  }, [source, asked]);
  useEffect(() => {
    if (!asked) return;
    let live = true;
    void source.usageSources().then((outcome) => {
      if (!live) return;
      const before = keptSources(source, connection)?.sources ?? null;
      const answer = { connection, sources: outcome.ok ? outcome.value : before };
      kept.set(source, answer);
      setRead(answer);
    });
    return () => {
      live = false;
    };
  }, [source, connection, asked, again, changes, ended, off]);
  return asked ? keptSources(source, connection) : undefined;
}
