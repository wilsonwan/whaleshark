import { errorCode } from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";
import type { Sessions } from "../sessions.ts";

export const noCoordinator = () =>
  new MethodError(
    errorCode.notFound,
    "The project has no coordinator. Make sure it has a folder and try again when the coordinator starts.",
  );

interface Options {
  sessions: Pick<Sessions, "restartAgent">;
  /** Refuses a project that is not there, or in which nothing may start now. */
  active: (id: string) => void;
  coordinator: (id: string) => string | undefined;
  /** Whether the running turn of a coordinator was begun by news. */
  tellsNews: (session: string) => boolean;
  /** Tells the news that waits at once. Starts nothing when there is none. */
  tellNews: (id: string, isOver: () => boolean) => Promise<void>;
  /** Called once a restart is over, however it ended. */
  over: (id: string) => void;
}

/** Restarts the coordinators of projects. */
export class Restarts {
  readonly #options: Options;
  readonly #running = new Map<string, Promise<void>>();

  constructor(options: Options) {
    this.#options = options;
  }

  /** Whether the coordinator is on its way back, so that it still counts as one that can act. */
  runs(id: string): boolean {
    return this.#running.has(id);
  }

  /** Two calls at the same time are one restart. */
  restart(id: string): Promise<void> {
    this.#options.active(id);
    const session = this.#options.coordinator(id);
    if (session === undefined) throw noCoordinator();
    const under = this.#running.get(id);
    if (under) return under;
    const restarting = this.#restart(id, session).finally(() => {
      this.#running.delete(id);
      this.#options.over(id);
    });
    this.#running.set(id, restarting);
    return restarting;
  }

  async #restart(id: string, session: string): Promise<void> {
    // So that `runs` says so from the first change on.
    await Promise.resolve();
    const { sessions, tellsNews, tellNews } = this.#options;
    await sessions.restartAgent(session, {
      isToldAgain: tellsNews(session),
      mayGoOn: () => this.#mayGoOn(id),
      rest: (isOver) => tellNews(id, isOver),
    });
  }

  #mayGoOn(id: string): boolean {
    try {
      this.#options.active(id);
      return true;
    } catch (error) {
      if (error instanceof MethodError) return false;
      throw error;
    }
  }
}
