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
  estimates?: Map<string, { tokens: Tokens; rates: Rates }>;
  priced?: Priced;

  record(
    key: string,
    input: bigint,
    output: bigint,
    read: bigint,
    write: bigint,
    cost: bigint | null,
    rates: Rates | undefined,
  ) {
    this.add(input, output, read, write);
    if (rates && rates.input > rates.cacheRead)
      this.savedPerMillion += read * (rates.input - rates.cacheRead);
    const kind = cost !== null ? "reported" : rates ? "estimated" : "unpriced";
    this.priced = this.priced && this.priced !== kind ? "mixed" : kind;
    if (cost !== null) this.reported += cost;
    else if (rates) this.#estimate(key, rates).add(input, output, read, write);
    else this.unpriced += input + output + read + write;
  }

  /** Counts what the other counted too, as if every row had been recorded here. */
  include(other: Figures) {
    this.add(other.input, other.output, other.cacheRead, other.cacheWrite);
    this.turns += other.turns;
    this.reported += other.reported;
    this.unpriced += other.unpriced;
    this.savedPerMillion += other.savedPerMillion;
    if (other.priced)
      this.priced = this.priced && this.priced !== other.priced ? "mixed" : other.priced;
    for (const [key, { tokens, rates }] of other.estimates ?? [])
      this.#estimate(key, rates).add(
        tokens.input,
        tokens.output,
        tokens.cacheRead,
        tokens.cacheWrite,
      );
  }

  #estimate(key: string, rates: Rates): Tokens {
    this.estimates ??= new Map();
    let estimate = this.estimates.get(key);
    if (!estimate) {
      estimate = { tokens: new Tokens(), rates };
      this.estimates.set(key, estimate);
    }
    return estimate.tokens;
  }

  result(): Report["totals"] {
    let estimated = 0n;
    for (const { tokens, rates } of this.estimates?.values() ?? []) {
      const product =
        tokens.input * rates.input +
        tokens.output * rates.output +
        tokens.cacheRead * rates.cacheRead +
        tokens.cacheWrite * rates.cacheWrite;
      estimated += (product + 500_000n) / 1_000_000n;
    }
    const requests = this.input + this.cacheRead;
    return {
      ...this.kinds,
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
  "at,id,session_id,turn_seq,project_id,agent,model,input,output,cache_read,cache_write,cost_micros";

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
];

export const modelKeyOf = (agent: string, model: string | null) => agent + ":" + (model ?? "");

/** Adds the tokens and the cost of a row, but not its turn. */
export function recordRow(row: UsageRow, price: ReturnType<typeof prices>, targets: Figures[]) {
  const [, , , , , agent, model, input, output, read, write, cost] = row;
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
    );
  }
}
