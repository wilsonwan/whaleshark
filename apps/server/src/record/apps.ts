import { appOperations, type AppOperation, type Params } from "@whaleshark/protocol";
import { known, type Attributes } from "./attributes.ts";
import { genAi } from "./genai.ts";
import type { Record as Recorder } from "./record.ts";

export const maxEntriesPerHour = 2000;
const hourMs = 3_600_000;
const oldestMs = 7 * 24 * hourMs;

type Given = Params<"record.add">;

const isOperation = (name: string): name is AppOperation =>
  (appOperations as readonly string[]).includes(name);

/** Takes what apps measured into the record. What is too much, too old or unknown is left out. */
export class AppEntries {
  readonly #record: Recorder;
  readonly #now: () => number;
  #hourFrom = 0;
  #inHour = 0;

  constructor(record: Recorder, now: () => number = Date.now) {
    this.#record = record;
    this.#now = now;
  }

  add({ now: theirs, entries }: Given, client: Attributes = {}): void {
    const now = this.#now();
    for (const entry of entries) {
      const { operation, trace, span, parent } = entry;
      const start = entry.start + now - theirs;
      const end = Math.round(start + entry.seconds * 1000);
      if (!isOperation(operation) || start > now || start < now - oldestMs) continue;
      if (!this.#hasRoom(now)) return;
      this.#record.add(
        operation,
        {
          ...client,
          "whaleshark.app.step": known("whaleshark.app.step", entry.step),
          "whaleshark.app.through_hub": entry.throughHub || undefined,
          [genAi.conversation]: entry.session,
          "error.type": known("error.type", entry.error),
          "whaleshark.outcome": entry.cancelled ? "cancelled" : undefined,
        },
        { trace, span, parent, start, end: Math.min(end, now) },
      );
    }
  }

  #hasRoom(now: number): boolean {
    if (now - this.#hourFrom >= hourMs || now < this.#hourFrom) {
      this.#hourFrom = now;
      this.#inHour = 0;
    }
    return ++this.#inHour <= maxEntriesPerHour;
  }
}
