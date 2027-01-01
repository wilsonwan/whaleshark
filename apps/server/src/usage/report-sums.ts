import type { ParsedParams } from "@whaleshark/protocol";
import { Figures, modelKeyOf } from "./figures.ts";
import type { prices } from "./prices.ts";

export type Question = ParsedParams<"usage.report">;
/** Estimated bytes available to each of the two in-memory indexes. */
export const blockBudget = 32 * 1024 * 1024;
export const quarter = 15 * 60_000;
export const startOf = (at: number) => at - (at % quarter);

type Count = number | bigint;

export function countOf(value: bigint | string) {
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : BigInt(value);
}

function plus(a: Count, b: Count): Count {
  if (typeof a === "number" && typeof b === "number" && Number.isSafeInteger(a + b)) return a + b;
  return BigInt(a) + BigInt(b);
}

class Tokens {
  input: Count = 0;
  output: Count = 0;
  read: Count = 0;
  write: Count = 0;
  cost: Count = 0;

  add(input: Count, output: Count, read: Count, write: Count, cost: Count) {
    this.input = plus(this.input, input);
    this.output = plus(this.output, output);
    this.read = plus(this.read, read);
    this.write = plus(this.write, write);
    this.cost = plus(this.cost, cost);
  }

  get size() {
    return plus(plus(this.input, this.output), plus(this.read, this.write));
  }
}

class Amounts {
  reported?: Tokens;
  unknown?: Tokens;
  fast?: Amounts;

  merge({ reported, unknown, fast }: Amounts) {
    if (fast) (this.fast ??= new Amounts()).merge(fast);
    if (reported)
      (this.reported ??= new Tokens()).add(
        reported.input,
        reported.output,
        reported.read,
        reported.write,
        reported.cost,
      );
    if (unknown)
      (this.unknown ??= new Tokens()).add(
        unknown.input,
        unknown.output,
        unknown.read,
        unknown.write,
        0,
      );
  }
}

export class Share extends Amounts {
  rows = 0;
  readonly at: number;
  readonly agent: string;
  readonly model: string | null;
  readonly modelKey: string;
  readonly session: string;
  readonly project: string;
  externalSession?: string;
  externalProject?: string;
  turns = 0;
  byAgent = 0;
  byProject = 0;
  byBoth = 0;
  #overlaps?: Map<string, { names: string[]; count: number }>;

  countOverlap(names: string[]) {
    const key = JSON.stringify(names);
    const previous = this.#overlaps?.get(key);
    if (previous) {
      previous.count++;
      return 0;
    }
    (this.#overlaps ??= new Map()).set(key, { names, count: 1 });
    return 96 + key.length * 4;
  }

  modelTurns(
    model: string | null,
    resolve: (agent: string, model: string | null) => string | null,
  ) {
    let turns = this.rows;
    for (const { names, count } of this.#overlaps?.values() ?? [])
      if (names.some((name) => resolve(this.agent, name) === model)) turns -= count;
    return turns;
  }

  constructor(at: number, agent: string, model: string | null, session: string, project: string) {
    super();
    this.at = at;
    this.agent = agent;
    this.model = model;
    this.modelKey = modelKeyOf(agent, model);
    this.session = session;
    this.project = project;
  }

  add(input: Count, output: Count, read: Count, write: Count, cost: Count | null, fast = false) {
    const bucket = fast ? (this.fast ??= new Amounts()) : this;
    const target =
      cost === null ? (bucket.unknown ??= new Tokens()) : (bucket.reported ??= new Tokens());
    target.add(input, output, read, write, cost ?? 0);
    this.rows++;
  }

  get size() {
    return plus(
      plus(this.reported?.size ?? 0, this.unknown?.size ?? 0),
      plus(this.fast?.reported?.size ?? 0, this.fast?.unknown?.size ?? 0),
    );
  }

  countTurn() {
    this.turns++;
    this.byAgent++;
    this.byProject++;
    this.byBoth++;
  }

  turnsFor({ agent, project }: Question) {
    return agent ? (project ? this.byBoth : this.byAgent) : project ? this.byProject : this.turns;
  }
}

export class Block {
  readonly shares: Share[] = [];
  #groups?: Map<string, Share>;
  bytes = 96;

  group(at: number, agent: string, model: string | null, session: string, project: string) {
    const first = this.shares[0];
    if (
      first &&
      first.agent === agent &&
      first.model === model &&
      first.session === session &&
      first.project === project
    )
      return first;
    const key = first ? JSON.stringify([agent, model, session, project]) : "";
    const found = this.#groups?.get(key);
    if (found) return found;
    const share = new Share(at, agent, model, session, project);
    this.bytes += 384 + 2 * (agent.length + (model?.length ?? 0) + session.length + project.length);
    if (first) (this.#groups ??= new Map()).set(key, share);
    this.shares.push(share);
    return share;
  }
}

export class Sums {
  turns = 0;
  size: Count = 0;
  #models = new Map<string, { agent: string; model: string | null; amounts: Amounts }>();

  include(part: Share, turns: number, model = part.model, key = part.modelKey) {
    this.turns += turns;
    this.size = plus(this.size, part.size);

    let item = this.#models.get(key);
    if (!item) {
      item = { agent: part.agent, model, amounts: new Amounts() };
      this.#models.set(key, item);
    }
    item.amounts.merge(part);
  }

  figures(price: ReturnType<typeof prices>) {
    const figures = new Figures();
    figures.turns = this.turns;
    for (const [key, { agent, model, amounts }] of this.#models) {
      const rates = model === null ? undefined : price(agent, model);
      for (const bucket of [amounts, amounts.fast]) {
        if (!bucket) continue;
        const { reported, unknown } = bucket;
        if (reported)
          figures.record(
            key,
            BigInt(reported.input),
            BigInt(reported.output),
            BigInt(reported.read),
            BigInt(reported.write),
            BigInt(reported.cost),
            rates,
            bucket === amounts.fast,
          );
        if (unknown)
          figures.record(
            key,
            BigInt(unknown.input),
            BigInt(unknown.output),
            BigInt(unknown.read),
            BigInt(unknown.write),
            null,
            rates,
            bucket === amounts.fast,
          );
      }
    }
    return figures;
  }
}
