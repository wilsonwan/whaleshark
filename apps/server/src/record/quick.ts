import type { Attributes, AttributeName } from "./attributes.ts";
import { operations, type OperationName } from "./operations.ts";

/** The lengths a summary tells apart: below 1 ms, below 2 ms, and so on, twice as long each time. */
export const quickLengths = 16;

interface Count {
  operation: OperationName;
  name: unknown;
  lengths: number[];
  total: number;
}

/** Counts the work that was too quick to be written one by one. */
export class QuickWork {
  #counts = new Map<string, Count>();

  add(operation: OperationName, given: Attributes, ms: number): void {
    const attribute = countedBy(operation);
    if (attribute === undefined) return;
    const name = given[attribute];
    const key = `${operation} ${String(name)}`;
    let count = this.#counts.get(key);
    if (count === undefined) {
      count = { operation, name, lengths: [], total: 0 };
      this.#counts.set(key, count);
    }
    const place = ms < 1 ? 0 : Math.min(quickLengths - 1, Math.floor(Math.log2(ms)) + 1);
    while (count.lengths.length <= place) count.lengths.push(0);
    count.lengths[place]!++;
    count.total += ms;
  }

  /** The attributes of one summary for each kind of work since the last time. */
  take(): Attributes[] {
    const summaries = [...this.#counts.values()].map(
      ({ operation, name, lengths, total }) =>
        ({
          "whaleshark.quick.operation": operation,
          [countedBy(operation)!]: name,
          "whaleshark.quick.lengths": lengths,
          "whaleshark.quick.total": total / 1000,
        }) as Attributes,
    );
    this.#counts.clear();
    return summaries;
  }
}

function countedBy(operation: OperationName): AttributeName | undefined {
  const found = operations[operation];
  return "counted" in found ? found.counted : undefined;
}
