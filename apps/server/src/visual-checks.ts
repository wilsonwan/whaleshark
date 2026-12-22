import {
  BrowserReadError,
  type VisualCheckParams,
  type VisualCheckResult,
} from "@whaleshark/protocol";
import type { ClientRequester } from "./connection.ts";
import type { SessionClock } from "./timeline.ts";

export const maxChecksPerMinute = 6;
const minuteMs = 60_000;
/** The name in the hello of the app on a computer, which has more power to spare than a phone. */
const desktopApp = "whaleshark-desktop";

export type VisualCheckAnswer = VisualCheckResult | "too-many" | "timed-out" | "no-app";

/** Has a connected app draw a visual out of sight. */
export class VisualChecks {
  #clock: SessionClock;
  #apps = new Map<ClientRequester, string>();
  #checked = new Map<string, number[]>();

  constructor(clock: SessionClock) {
    this.#clock = clock;
  }

  connect(app: ClientRequester, name: string): void {
    if (app.checkVisual && app.features.includes("visualChecks")) this.#apps.set(app, name);
  }

  disconnect(app: ClientRequester): void {
    this.#apps.delete(app);
  }

  /** Asks the next app when one cannot draw, but not when one took all the time there is. */
  async check(params: VisualCheckParams, signal: AbortSignal): Promise<VisualCheckAnswer> {
    if (!this.#apps.size) return "no-app";
    if (!this.#take(params.session)) return "too-many";
    const desktopFirst = [...this.#apps].sort(
      ([, a], [, b]) => Number(b === desktopApp) - Number(a === desktopApp),
    );
    for (const [app] of desktopFirst) {
      try {
        return await app.checkVisual!(params, signal);
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof BrowserReadError)) throw error;
        if (error.code === "timed_out") return "timed-out";
      }
    }
    return "no-app";
  }

  #take(session: string): boolean {
    const now = this.#clock.now();
    for (const [id, times] of this.#checked) {
      const recent = times.filter((time) => time > now - minuteMs);
      if (recent.length) this.#checked.set(id, recent);
      else this.#checked.delete(id);
    }
    const recent = this.#checked.get(session) ?? [];
    if (recent.length >= maxChecksPerMinute) return false;
    this.#checked.set(session, [...recent, now]);
    return true;
  }
}
