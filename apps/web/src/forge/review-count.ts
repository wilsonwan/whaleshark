import { useEffect, useState } from "react";
import { useConnection, useSource, useSourceState } from "../sessions/data";
import { ready } from "../sessions/merged-source";
import { distinctTotal, readProjectPage } from "./all-reads";
import { waitingForMe } from "./groups";
import { eligible } from "./navigation";
import { outsideGitHub } from "./Problem";

/** How often the sidebar asks again while the window is in front. */
export const reviewCountEveryMs = 10 * 60_000;

/**
  Open pull requests waiting for my review across the listed projects. Null while offline and
  until the first answer for the listed projects. When a project's read fails, the last whole count
  for the same projects stays.
*/
export function useReviewCount() {
  const source = useSource();
  const online = ready(useConnection());
  const listed = eligible(useSourceState())
    .map((p) => p.machine + "/" + p.id)
    .join("\n");
  const [kept, setKept] = useState<{
    source: typeof source;
    listed: string;
    count: number | null;
  } | null>(null);
  useEffect(() => {
    if (!online || !listed) return;
    let stopped = false;
    let last = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function read() {
      clearTimeout(timer);
      if (document.hidden || stopped) return;
      last = Date.now();
      const outcomes = await Promise.all(
        eligible(source.getState()).map((p) =>
          readProjectPage(source, p, waitingForMe, { wanted: () => !stopped }),
        ),
      );
      if (stopped) return;
      const partial = outcomes.some(
        (outcome) => !outcome.ok && !outsideGitHub.has(outcome.failure.code ?? ""),
      );
      const total = distinctTotal(outcomes);
      setKept((before) => {
        const same = before?.source === source && before.listed === listed;
        const count = partial && same && before.count !== null ? before.count : total;
        return { source, listed, count };
      });
      timer = setTimeout(() => void read(), reviewCountEveryMs);
    }
    function shown() {
      if (!document.hidden && Date.now() - last >= reviewCountEveryMs) void read();
    }
    document.addEventListener("visibilitychange", shown);
    void read();
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", shown);
    };
  }, [source, online, listed]);
  return online && kept?.source === source && kept.listed === listed ? kept.count : null;
}
