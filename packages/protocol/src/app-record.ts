import {
  maxRecordEntries,
  type AppError,
  type AppOperation,
  type AppStep,
  type RecordEntry,
} from "./record.ts";
import { formatTrace, newTrace, type Trace } from "./trace.ts";

/** The most entries kept while they cannot be handed over. The oldest go first. */
export const maxKeptEntries = maxRecordEntries;

type Ending = { error?: AppError | (string & {}); cancelled?: true; throughHub?: boolean };

export interface AppWork {
  readonly id: Trace;
  /** For the call that is a part of this work. */
  readonly trace: string;
  /** Counts once. */
  end(ending?: Ending): void;
}

interface AppRecordOptions {
  /** Called after work ended that is part of nothing else. */
  ended?: () => void;
  now?: () => number;
  /** Milliseconds that never jump. */
  steady?: () => number;
}

/** Measures what an app does, in memory, until its server takes it. */
export class AppRecord {
  #kept: RecordEntry[] = [];
  readonly #ended: () => void;
  readonly #now: () => number;
  readonly #steady: () => number;

  constructor({ ended, now, steady }: AppRecordOptions = {}) {
    this.#ended = ended ?? (() => {});
    this.#now = now ?? (() => Date.now());
    this.#steady = steady ?? (() => performance.now());
  }

  start(
    operation: AppOperation,
    { of, step, session }: { of?: AppWork; step?: AppStep; session?: string } = {},
  ): AppWork {
    const id = newTrace(of?.id);
    const start = this.#now();
    const from = this.#steady();
    let ended = false;
    return {
      id,
      trace: formatTrace(id),
      end: ({ error, cancelled, throughHub } = {}) => {
        if (ended) return;
        ended = true;
        this.#keep([
          {
            ...id,
            ...(of && { parent: of.id.span }),
            operation,
            start,
            seconds: Math.min(86_400, Math.max(0, this.#steady() - from) / 1000),
            ...(step && { step }),
            ...(session !== undefined && { session }),
            ...(error !== undefined && { error: error.slice(0, 64) }),
            ...(cancelled && { cancelled }),
            ...(throughHub && { throughHub }),
          },
        ]);
        if (!of) this.#ended();
      },
    };
  }

  /**
   * Hands over what is kept. `add` calls `record.add` and says whether the server answered. What it
   * did not answer is kept for the next time.
   */
  async handOver(
    add: (params: { now: number; entries: RecordEntry[] }) => Promise<boolean>,
  ): Promise<void> {
    const entries = this.#kept;
    if (entries.length === 0) return;
    this.#kept = [];
    if (!(await add({ now: this.#now(), entries }))) {
      const later = this.#kept;
      this.#kept = [];
      this.#keep([...entries, ...later]);
    }
  }

  #keep(entries: readonly RecordEntry[]): void {
    this.#kept = [...this.#kept, ...entries].slice(-maxKeptEntries);
  }
}
