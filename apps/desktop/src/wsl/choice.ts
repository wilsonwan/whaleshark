import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { systemId } from "./systems";

const fileName = "linux-system.json";

interface Choice {
  system: string;
  /** The server has answered from this system, and was not missing there since. */
  served: boolean;
}

/** The id of the chosen Linux system, kept apart from the connections, which a person can edit. */
export class ChoiceStore {
  #path: string;
  constructor(folder: string) {
    this.#path = join(folder, fileName);
  }
  read(): Choice | undefined {
    try {
      const { system, served } = JSON.parse(readFileSync(this.#path, "utf8")) as {
        system?: unknown;
        served?: unknown;
      };
      if (typeof system !== "string" || !systemId.test(system)) return;
      return { system, served: served === true };
    } catch {
      return;
    }
  }
  write(choice: Choice): void {
    const made = `${this.#path}.${process.pid}`;
    writeFileSync(made, JSON.stringify(choice) + "\n");
    renameSync(made, this.#path);
  }
}
