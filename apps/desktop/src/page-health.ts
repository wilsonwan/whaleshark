import type { WebContents } from "electron";
import { answers } from "./page-view";

const checkMs = 2000;
/** How many checks in a row a page may leave unanswered, so about 8 seconds. */
const missedChecks = 4;
/** In kilobytes, as Electron measures it. */
export const memoryLimit = 1024 * 1024;

interface Watched {
  contents: WebContents;
  missed: number;
  stop: (reason: "unresponsive" | "stopped") => void;
}

/** Stops a page that no longer answers or that takes too much memory. */
export class PageHealth {
  #pages = new Set<Watched>();
  #timer: NodeJS.Timeout | undefined;
  private readonly metrics: () => Pick<Electron.ProcessMetric, "pid" | "memory">[];
  constructor(metrics: () => Pick<Electron.ProcessMetric, "pid" | "memory">[]) {
    this.metrics = metrics;
  }
  watch(contents: WebContents, stop: Watched["stop"]) {
    const page = { contents, stop, missed: 0 };
    this.#pages.add(page);
    this.#timer ??= setInterval(() => this.#check(), checkMs);
    return () => {
      this.#pages.delete(page);
      if (this.#pages.size) return;
      clearInterval(this.#timer);
      this.#timer = undefined;
    };
  }
  #check() {
    const used = new Map(this.metrics().map(({ pid, memory }) => [pid, memory.workingSetSize]));
    for (const page of this.#pages) {
      if (page.contents.isDestroyed()) continue;
      if ((used.get(page.contents.getOSProcessId()) ?? 0) > memoryLimit) page.stop("stopped");
      else if (page.missed === missedChecks) page.stop("unresponsive");
      else if (page.missed++ === 0)
        void answers(page.contents).then(
          () => (page.missed = 0),
          () => {},
        );
    }
  }
}
