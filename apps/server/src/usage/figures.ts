import type { Result } from "@whaleshark/protocol";
import type { prices, Rates } from "./prices.ts";

type Report = Result<"usage.report">;
type Priced = Report["totals"]["priced"];

export function exact(n: bigint) {
  return n <= Number.MAX_SAFE_INTEGER ? Number(n) : n.toString();
}

export class Tokens {
  input = 0n;
  output = 0n;
  cacheRead = 0n;
  cacheWrite = 0n;

  get size() {
    return this.input + this.output + this.cacheRead + this.cacheWrite;
  }

  get kinds() {
    return {
      input: exact(this.input),
      output: exact(this.output),
      cacheRead: exact(this.cacheRead),
      cacheWrite: exact(this.cacheWrite),
    };
  }

  add(input: bigint, output: bigint, cacheRead: bigint, cacheWrite: bigint) {
    this.input += input;
    this.output += output;
    this.cacheRead += cacheRead;
    this.cacheWrite += cacheWrite;
  }
}

export class Figures extends Tokens {
  turns = 0;
  reported = 0n;
  unpriced = 0n;
  savedPerMillion = 0n;
  customPrice = false;
  #fast = false;
  #partial = false;
  #reportedFast = 0n;
  #products = new Map<
    string,
    { standard: bigint; fast: bigint; comparison?: { normal: bigint; fast: bigint } }
  >();
  priced?: Priced;

  #amounts(key: string) {
    let amounts = this.#products.get(key);
    if (!amounts) {
      amounts = { standard: 0n, fast: 0n };
      this.#products.set(key, amounts);
    }
    return amounts;
  }

  record(
    key: string,
    input: bigint,
    output: bigint,
    read: bigint,
    write: bigint,
    cost: bigint | null,
    standard: Rates | undefined,
    fast = false,
  ) {
    this.add(input, output, read, write);
    const rates = fast ? (standard?.fast ?? standard) : standard;
    const product = (rate: Rates) =>
      input * rate.input + output * rate.output + read * rate.cacheRead + write * rate.cacheWrite;
    if (rates && rates.input > rates.cacheRead)
      this.savedPerMillion += read * (rates.input - rates.cacheRead);
    const kind = cost !== null ? "reported" : rates ? "estimated" : "unpriced";
    this.priced = this.priced && this.priced !== kind ? "mixed" : kind;
    if (cost !== null) this.reported += cost;
    else if (rates) {
      this.#amounts(key)[fast ? "fast" : "standard"] += product(rates);
      this.customPrice ||= rates.custom;
    } else this.unpriced += input + output + read + write;
    if (fast) {
      this.#fast = true;
      this.#reportedFast += cost ?? 0n;
      if (standard?.fast) {
        const pair = (this.#amounts(key).comparison ??= { normal: 0n, fast: 0n });
        pair.normal += product(standard);
        pair.fast += product(standard.fast);
        this.customPrice ||= standard.fast.custom;
      } else this.#partial = true;
    }
  }

  include(other: Figures) {
    this.add(other.input, other.output, other.cacheRead, other.cacheWrite);
    this.turns += other.turns;
    this.reported += other.reported;
    this.unpriced += other.unpriced;
    this.savedPerMillion += other.savedPerMillion;
    this.#fast ||= other.#fast;
    this.#partial ||= other.#partial;
    this.#reportedFast += other.#reportedFast;
    this.customPrice ||= other.customPrice;
    if (other.priced)
      this.priced = this.priced && this.priced !== other.priced ? "mixed" : other.priced;
    for (const [key, amounts] of other.#products) {
      const item = this.#amounts(key);
      item.standard += amounts.standard;
      item.fast += amounts.fast;
      if (amounts.comparison) {
        const pair = (item.comparison ??= { normal: 0n, fast: 0n });
        pair.normal += amounts.comparison.normal;
        pair.fast += amounts.comparison.fast;
      }
    }
  }

  result(): Report["totals"] {
    const round = (product: bigint) => (product + 500_000n) / 1_000_000n;
    let estimated = 0n;
    let fastCost = this.#reportedFast;
    let extra: bigint | null = null;
    for (const { standard, fast, comparison } of this.#products.values()) {
      estimated += round(standard + fast);
      fastCost += round(fast);
      if (comparison) extra = (extra ?? 0n) + round(comparison.fast) - round(comparison.normal);
    }
    const requests = this.input + this.cacheRead;
    return {
      ...this.kinds,
      ...(this.#fast && {
        speed: {
          standardCostMicros: exact(estimated + this.reported - fastCost),
          fastCostMicros: exact(fastCost),
          extraCostMicros: extra === null ? null : exact(extra),
          partial: this.#partial,
        },
      }),
      turns: this.turns,
      reportedCostMicros: exact(this.reported),
      estimatedCostMicros: exact(estimated),
      unpricedTokens: exact(this.unpriced),
      cacheSavingsMicros: exact((this.savedPerMillion + 500_000n) / 1_000_000n),
      cacheHitRate: requests ? Number(this.cacheRead) / Number(requests) : null,
      priced: this.priced ?? "unpriced",
    };
  }
}

export const usageFields =
  "at,id,session_id,turn_seq,project_id,agent,model,input,output,cache_read,cache_write,cost_micros,fast";

/** The values of `usageFields`, read as arrays with big integers. */
export type UsageRow = [
  bigint,
  bigint,
  string,
  bigint,
  string,
  string,
  string | null,
  bigint | string,
  bigint | string,
  bigint | string,
  bigint | string,
  bigint | string | null,
  bigint | null,
];

export const modelKeyOf = (agent: string, model: string | null) => agent + ":" + (model ?? "");

/** Adds the tokens and the cost of a row, but not its turn. */
export function recordRow(row: UsageRow, price: ReturnType<typeof prices>, targets: Figures[]) {
  const [, , , , , agent, model, input, output, read, write, cost, fast] = row;
  const rates = model !== null ? price(agent, model) : undefined;
  for (const figures of targets) {
    figures.record(
      modelKeyOf(agent, model),
      BigInt(input),
      BigInt(output),
      BigInt(read),
      BigInt(write),
      cost === null ? null : BigInt(cost),
      rates,
      fast === 1n,
    );
  }
}
