import type { DeviceInput } from "@whaleshark/protocol";

type Touch = Extract<DeviceInput, { type: "touch" }>;

/**
 * The fingers that one viewer has on a screen. They get numbers of their own, so that two viewers do
 * not move each other's, and none stays down when its viewer goes.
 */
export class Fingers {
  static #next = 0;
  readonly #down = new Map<number, Touch>();

  get areDown(): boolean {
    return this.#down.size > 0;
  }

  /** The touch to pass on, or undefined for a finger that is not on this screen. */
  touch(touch: Touch): Touch | undefined {
    const known = this.#down.get(touch.finger);
    if (!known && touch.phase !== "down") return;
    const phase = known && touch.phase === "down" ? "move" : touch.phase;
    const own = { ...touch, phase, finger: known?.finger ?? Fingers.#next++ };
    if (phase === "up" || phase === "cancel") this.#down.delete(touch.finger);
    else this.#down.set(touch.finger, own);
    return own;
  }

  /** The touches that take every finger away without a tap. */
  lift(): Touch[] {
    const lifted = [...this.#down.values()].map(
      (touch) => ({ ...touch, phase: "cancel" }) as const,
    );
    this.#down.clear();
    return lifted;
  }
}
