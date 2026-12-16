import { useEffect, useState } from "react";
import { useConnection, useSource, useSourceState } from "../sessions/data";
import { ready } from "../sessions/merged-source";
import { distinctTotal, readProjectPage } from "./all-reads";
import { waitingForMe } from "./groups";
import { eligible } from "./navigation";

/** How often the sidebar asks again while the window is in front. */
export const reviewCountEveryMs = 10 * 60_000;

/**
  Open pull requests waiting for my review across the listed projects. Null while offline and
  until the first answer for the current projects.
*/
export function useReviewCount() {
  const source = useSource();
  const online = ready(useConnection());
  const listed = eligible(useSourceState())
    .map((p) => p.machine + "/" + p.id)
    .join("\n");
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    setCount(null);
    if (!online || !listed) return;
    let stopped = false;
    let last = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function read() {
      clearTimeout(timer);
      if (document.hidden || stopped) return;
      last = Date.now();
      const listed = eligible(source.getState());
      const outcomes = await Promise.all(
        listed.map((p) => readProjectPage(source, p, waitingForMe, { wanted: () => !stopped })),
      );
      if (stopped) return;
      setCount(distinctTotal(outcomes));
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
  return count;
}
