import { errorCode } from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import type { Missions, Session } from "../../sessions";
import { onePerProject } from "../library-store";
import { ownId, problemOf } from "./move-in";

export type Moving = Pick<Session, "id" | "machine" | "title">;

export interface NotMoved {
  session: Moving;
  reason: string;
}

export interface MoverState {
  /** The number of the session under way, from 1, and how many there are. */
  step: { at: number; total: number } | undefined;
  /** What may only move with less permission than it has. */
  tooHigh: readonly Moving[];
  notMoved: readonly NotMoved[];
  /** What a screen reader hears at the end. */
  said: string;
}

const count = (sessions: number) => (sessions === 1 ? "1 session" : `${sessions} sessions`);

/** Moves sessions into one project, one after the other, whatever the person looks at. */
export class Mover {
  readonly #store: Missions;
  readonly #id: string;
  readonly #listeners = new Set<() => void>();
  #waiting: { session: Moving; lowerMode: boolean }[] = [];
  #isRunning = false;
  #state: MoverState = { step: undefined, tooHigh: [], notMoved: [], said: "" };

  constructor(store: Missions, id: string) {
    this.#store = store;
    this.#id = id;
  }

  snapshot = () => this.#state;

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  move(sessions: readonly Moving[], lowerMode = false) {
    this.#waiting.push(...sessions.map((session) => ({ session, lowerMode })));
    if (!this.#isRunning && this.#waiting.length) void this.#run();
  }

  tryAgain = () => {
    const sessions = this.#state.notMoved.map(({ session }) => session);
    this.#publish({ notMoved: [] });
    this.move(sessions);
  };

  dismiss = () => this.#publish({ notMoved: [] });

  moveAndLower = () => {
    const { tooHigh } = this.#state;
    this.#publish({ tooHigh: [] });
    this.move(tooHigh, true);
  };

  leave = () => this.#publish({ tooHigh: [] });

  #publish(change: Partial<MoverState>) {
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }

  async #run() {
    this.#isRunning = true;
    let at = 0;
    let moved = 0;
    for (let next = this.#waiting.shift(); next; next = this.#waiting.shift()) {
      at++;
      this.#publish({ step: { at, total: at + this.#waiting.length }, said: "" });
      if (await this.#moveOne(next.session, next.lowerMode)) moved++;
    }
    this.#isRunning = false;
    this.#publish({
      step: undefined,
      said: moved ? `Moved ${count(moved)} into this project.` : "",
    });
  }

  async #moveOne(session: Moving, lowerMode: boolean) {
    try {
      await this.#store.call("missions.addSession", {
        id: this.#id,
        session: ownId(session),
        ...(lowerMode && { lowerMode }),
      });
      return true;
    } catch (problem) {
      const { code, text } = problemOf(problem);
      if (code === errorCode.modeTooHigh)
        this.#publish({ tooHigh: [...this.#state.tooHigh, session] });
      else this.#publish({ notMoved: [...this.#state.notMoved, { session, reason: text }] });
      return false;
    }
  }
}

export const moverOf = onePerProject((store, id) => new Mover(store, id));

export function useMover(store: Missions, id: string): MoverState & { mover: Mover } {
  const mover = moverOf(store, id);
  return { ...useSyncExternalStore(mover.subscribe, mover.snapshot, mover.snapshot), mover };
}
