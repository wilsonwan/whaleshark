import { z } from "zod";
import type { MissionStore } from "./store.ts";

const actSchema = z.object({
  act: z.enum(["resolved", "reopened", "dismissed", "restored", "started", "changed"]),
  /** The person changed the task before the start. */
  changed: z.literal(true).optional(),
  /**
   * `message` for a thread that the message of a schedule or of another session opened, `schedule`
   * for one that an automation started, and `quiet` for one in which nothing happened for a week.
   */
  by: z.enum(["person", "message", "schedule", "quiet"]),
  at: z.number(),
});
export type ThreadEdit = z.output<typeof actSchema>;
export type ThreadAct = ThreadEdit["act"];
/** What changes a thread at once. A start and a changed task have ways of their own. */
export type EditAct = Exclude<ThreadAct, "started" | "changed">;
export type ToldAct = ThreadEdit & { part: string };

const opposites: Partial<Record<ThreadAct, ThreadAct>> = {
  resolved: "reopened",
  reopened: "resolved",
  dismissed: "restored",
  restored: "dismissed",
};

function readAct(text: string): ThreadEdit | undefined {
  try {
    return actSchema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

/**
 * What happened to the threads beside the chat and the coordinator does not know yet. The methods
 * that write run in the caller's transaction, and what they return is for after its commit.
 */
export class Untold {
  readonly #store: MissionStore;
  /** Acts of the person that no turn has carried, each with what was to be told before it. */
  readonly #fresh = new Map<string, string | null>();
  readonly #carried = new Map<string, ReadonlyMap<string, string>>();

  constructor(store: MissionStore) {
    this.#store = store;
  }

  add(mission: string, part: string, { ...edit }: ThreadEdit): () => void {
    const before = this.#store.untold(mission).get(part) ?? null;
    const last = before === null ? undefined : readAct(before);
    if (edit.act === "started" && (last?.act === "changed" || last?.changed)) edit.changed = true;
    const earlier = this.#fresh.get(part);
    const isTakenBack =
      earlier !== undefined &&
      last !== undefined &&
      edit.by === "person" &&
      last.act === opposites[edit.act];
    this.#store.setUntold(mission, part, isTakenBack ? earlier : JSON.stringify(edit));
    return () => {
      if (isTakenBack || edit.by !== "person") this.#fresh.delete(part);
      else this.#fresh.set(part, before);
    };
  }

  /** For a change that the coordinator made, which it knows. */
  forget(mission: string, part: string): () => void {
    this.#store.setUntold(mission, part, null);
    return () => this.#fresh.delete(part);
  }

  /** Gives a turn of the coordinator all that is to be told. It stays until that turn ended well. */
  carry(mission: string): ToldAct[] {
    const carried = new Map<string, string>();
    const acts: ToldAct[] = [];
    for (const [part, text] of this.#store.untold(mission)) {
      const edit = readAct(text);
      if (!edit) continue;
      acts.push({ ...edit, part });
      carried.set(part, text);
      this.#fresh.delete(part);
    }
    this.#carried.set(mission, carried);
    return acts;
  }

  finish(mission: string, isDone: boolean): void {
    const carried = this.#carried.get(mission);
    this.#carried.delete(mission);
    if (!carried || !isDone) return;
    for (const [part, act] of carried) {
      this.#store.clearTold(mission, part, act);
      if (this.#fresh.get(part) === act) this.#fresh.set(part, null);
    }
  }
}
