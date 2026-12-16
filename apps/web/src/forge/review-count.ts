import { useEffect, useState } from "react";
import { useConnection, useSource, useSourceState } from "../sessions/data";
import { ready } from "../sessions/merged-source";
import { readProjectPage } from "./all-reads";
import { filterFor } from "./Filters";
import { eligible, repositoryKey } from "./navigation";
import { withShow } from "./show";

/** How often the sidebar asks again while the window is in front. */
export const reviewCountEveryMs = 10 * 60_000;

const waitingForMe = filterFor(
  "pullRequests",
  withShow({ state: "open", sort: "updated" }, "needs-review"),
)!;

/** Open pull requests waiting for my review across the listed projects, or null before the first answer. */
export function useReviewCount() {
  const source = useSource();
  const online = ready(useConnection());
  const listing = eligible(useSourceState()).length > 0;
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    if (!online || !listing) return;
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
      const totals = new Map<string, number>();
      for (const outcome of outcomes)
        if (outcome.ok) totals.set(repositoryKey(outcome.value.repository), outcome.value.total);
      setCount(totals.size ? [...totals.values()].reduce((a, b) => a + b, 0) : null);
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
  }, [source, online, listing]);
  return count;
}
