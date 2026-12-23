import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { systemId } from "./systems";

const fileName = "linux-system.json";

/** The id of the chosen Linux system, kept apart from the connections, which a person can edit. */
export class ChoiceStore {
  #path: string;
  constructor(folder: string) {
    this.#path = join(folder, fileName);
  }
  read(): string | undefined {
    try {
      const { system } = JSON.parse(readFileSync(this.#path, "utf8")) as { system?: unknown };
      return typeof system === "string" && systemId.test(system) ? system : undefined;
    } catch {
      return;
    }
  }
  write(system: string): void {
    const made = `${this.#path}.${process.pid}`;
    writeFileSync(made, JSON.stringify({ system }) + "\n");
    renameSync(made, this.#path);
  }
}
