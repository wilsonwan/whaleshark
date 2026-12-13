import { CheckView, cut, isFields, type Fields } from "./claude-code-check.ts";
import type { TimelineItem } from "../packages/protocol/src/index.ts";
import { constants as flags, openSync, closeSync, fstatSync, readSync } from "node:fs";

export const notesFileName = "notes.txt";

export const permissionMethod = "session/request_permission";

export const maxListed = 50;
export const maxTextLength = 600;

export type Direction = "from" | "to";

export interface AcpLogged {
  session: string;
  direction: Direction;
  message: Fields;
}

export function idOf(message: Fields): string | undefined {
  return typeof message.id === "string" || typeof message.id === "number"
    ? `${typeof message.id}:${message.id}`
    : undefined;
}

export function methodOf(message: Fields): string | undefined {
  return typeof message.method === "string" ? message.method : undefined;
}

export function nameOf(value: unknown, fallback: string): string {
  return typeof value === "string" && value !== "" ? value : fallback;
}

export function paramsOf(message: Fields): Fields {
  return isFields(message.params) ? message.params : {};
}

export interface PermissionObservation {
  offered: string[];
  chosen: string | undefined;
}

export function permissionObservations(entries: readonly AcpLogged[]): PermissionObservation[] {
  const pending = new Map<
    string,
    { observation: PermissionObservation; optionKinds: Map<string, string> }
  >();
  const found: PermissionObservation[] = [];
  for (const { session, direction, message } of entries) {
    const id = idOf(message);
    if (id === undefined) continue;
    const key = `${session}:${id}`;
    if (direction === "from" && methodOf(message) === permissionMethod) {
      if (pending.has(key) || found.length >= maxListed) continue;
      const options = paramsOf(message).options;
      const kindById = new Map<string, string>();
      const offered: string[] = [];
      for (const option of Array.isArray(options) ? options.slice(0, maxListed) : []) {
        if (!isFields(option)) continue;
        const kind = nameOf(option.kind, "(no kind)");
        offered.push(cut(kind, 60));
        if (typeof option.optionId === "string") kindById.set(option.optionId, kind);
      }
      const observation = { offered, chosen: undefined };
      pending.set(key, { observation, optionKinds: kindById });
      found.push(observation);
    } else if (direction === "to" && methodOf(message) === undefined) {
      const entry = pending.get(key);
      if (!entry) continue;
      pending.delete(key);
      const outcome = isFields(message.result) ? message.result.outcome : undefined;
      if (isFields(outcome) && outcome.outcome === "selected") {
        const optionId = typeof outcome.optionId === "string" ? outcome.optionId : "";
        entry.observation.chosen = cut(
          nameOf(entry.optionKinds.get(optionId), "(an unknown option)"),
          60,
        );
      } else if (isFields(outcome)) {
        entry.observation.chosen = "cancelled";
      }
    }
  }
  return found;
}

export function matchesFile(path: string, expected?: Buffer) {
  let file;
  try {
    file = openSync(path, flags.O_RDONLY | flags.O_NONBLOCK | flags.O_NOFOLLOW);
    if (!fstatSync(file).isFile()) return false;
    if (!expected) return true;
    const bytes = Buffer.alloc(expected.length + 1);
    return (
      readSync(file, bytes) === expected.length &&
      bytes.subarray(0, expected.length).equals(expected)
    );
  } catch (caught) {
    if (!(caught instanceof Error && "code" in caught)) throw caught;
    return false;
  } finally {
    if (file !== undefined) closeSync(file);
  }
}

export class AcpCheckView extends CheckView {
  #observe?: (items: readonly TimelineItem[]) => void;
  watchFile(path: string, expected?: Buffer) {
    const since = this.highestSeq;
    let changedBy: string | null = null;
    this.#observe = matchesFile(path, expected)
      ? undefined
      : (items) => {
          const completed = items.find(
            (item) => item.seq > since && item.kind === "tool" && item.status !== "running",
          );
          if (!completed || !matchesFile(path, expected)) return;
          changedBy = completed.id;
          this.#observe = undefined;
        };
    return () => {
      this.#observe = undefined;
      return changedBy;
    };
  }
  override applyItems(items: readonly TimelineItem[]) {
    super.applyItems(items);
    this.#observe?.(items);
  }
}
