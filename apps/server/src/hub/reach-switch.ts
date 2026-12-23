import type { DatabaseSync } from "node:sqlite";

/**
 * Whether a person lets devices reach computers through the chosen hub: on the hub for all of them,
 * and on another computer for that one.
 */
export class ReachSwitch {
  readonly #db: DatabaseSync;
  #hub: string | null = null;
  #isOn = false;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  get isOn(): boolean {
    return this.#isOn;
  }

  /** A choice for another hub ends with that hub. */
  use(hub: string | null): void {
    this.#hub = hub;
    const row = this.#db.prepare("SELECT hub FROM hub_reach").get();
    this.#isOn = hub !== null && row?.hub === hub;
    if (row && !this.#isOn) this.#db.exec("DELETE FROM hub_reach");
  }

  /** False when it was so already. */
  set(isOn: boolean): boolean {
    if (isOn === this.#isOn || this.#hub === null) return false;
    this.#isOn = isOn;
    if (isOn)
      this.#db.prepare("INSERT OR REPLACE INTO hub_reach (only, hub) VALUES (1, ?)").run(this.#hub);
    else this.#db.exec("DELETE FROM hub_reach");
    return true;
  }
}
