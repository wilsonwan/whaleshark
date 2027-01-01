import { setImmediate } from "node:timers/promises";
import {
  errorCode,
  missionLimits,
  type ParsedParams,
  resolveModels,
  type ModelAlias,
  type PriceRow,
  type Result,
} from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";
import type { UsageHistory } from "./history.ts";
import { prices, pricesAsOf } from "./prices.ts";
import { Figures, modelKeyOf, recordRow, Tokens, usageFields, type UsageRow } from "./figures.ts";

type Report = Result<"missions.usage">;
type Thread = Pick<Report["threads"][number], "id" | "title" | "session">;

interface Question extends Omit<ParsedParams<"missions.usage">, "id"> {
  /** All that belong to the project. The coordinator and its subagents have no part. */
  sessions: { session: string; part: string | null }[];
  /** The parts of the plan. */
  threads: Thread[];
  aliases?: ModelAlias[];
}

const beforeAllTurns = -(2n ** 63n);

class Share extends Figures {
  readonly models = new Map<string, { agent: string; model: string | null; tokens: Tokens }>();

  recordUsage(row: UsageRow, price: ReturnType<typeof prices>) {
    recordRow(row, price, [this]);
    const [, , , , , agent, model, input, output, read, write] = row;
    const key = modelKeyOf(agent, model);
    const used = this.models.get(key) ?? { agent, model, tokens: new Tokens() };
    used.tokens.add(BigInt(input), BigInt(output), BigInt(read), BigInt(write));
    this.models.set(key, used);
  }

  shown() {
    const models = [...this.models]
      .sort(
        ([a, one], [b, other]) =>
          largestFirst(one.tokens.size, other.tokens.size) || (a < b ? -1 : 1),
      )
      .slice(0, missionLimits.usageModels)
      .map(([, { agent, model, tokens }]) => ({ agent, model, tokens: tokens.kinds }));
    return { ...this.result(), models };
  }
}

const largestFirst = (a: bigint, b: bigint) => (a === b ? 0 : a > b ? -1 : 1);

/** Reads whole turns, so `step` is only about how many rows are read at once. */
export async function missionUsageReport(
  { db }: UsageHistory,
  { sessions, threads, aliases = [], since = 0, until = Number.MAX_SAFE_INTEGER, thread }: Question,
  overrides: PriceRow[] = [],
  step = 10_000,
  now = () => performance.now(),
): Promise<Report> {
  const deadline = now() + 5000;
  const price = prices(overrides);
  const resolve = resolveModels(aliases);
  const query = db.prepare(`SELECT ${usageFields} FROM usage
    WHERE session_id = ? AND turn_seq > ? AND at >= ? AND at < ? ORDER BY turn_seq`);
  query.setReturnArrays(true);
  query.setReadBigInts(true);

  /** Returns the last turn that was read when there are more. */
  function read(share: Share, session: string, after: bigint): bigint | undefined {
    let turn = after;
    let count = 0;
    const times = new Set<bigint>();
    const rows = query.iterate(session, after, since, until) as unknown as Iterable<UsageRow>;
    for (const row of rows) {
      const [at, , , seq] = row;
      if (seq !== turn) {
        if (count >= step) return turn;
        turn = seq;
        times.clear();
      }
      count++;
      if (!times.has(at)) {
        times.add(at);
        share.turns++;
      }
      row[6] = resolve(row[5], row[6]);
      share.recordUsage(row, price);
    }
    return undefined;
  }

  const shares = new Map<string | null, Share>();
  const shareOf = (part: string | null) => {
    let share = shares.get(part);
    if (!share) shares.set(part, (share = new Share()));
    return share;
  };
  for (const { session, part } of sessions) {
    let after: bigint | undefined = beforeAllTurns;
    while (after !== undefined) {
      after = read(shareOf(part), session, after);
      await setImmediate();
      if (now() >= deadline)
        throw new MethodError(
          errorCode.timedOut,
          "The usage of this project could not be read within 5 seconds. Try again.",
        );
    }
  }

  const rows = threads
    .map((one) => ({ ...one, share: shareOf(one.id) }))
    .filter(({ id, share }) => (thread === undefined ? share.turns > 0 : id === thread))
    .sort((a, b) => largestFirst(a.share.size, b.share.size) || (a.id < b.id ? -1 : 1))
    .slice(0, missionLimits.usageThreads);
  const coordinator = shareOf(null);
  const inRows = new Set([coordinator, ...rows.map(({ share }) => share)]);
  const totals = new Figures();
  const others = new Figures();
  for (const share of shares.values()) {
    totals.include(share);
    if (!inRows.has(share)) others.include(share);
  }
  return {
    totals: totals.result(),
    coordinator: coordinator.shown(),
    threads: rows.map(({ id, title, session, share }) => ({
      id,
      title,
      session,
      ...share.shown(),
    })),
    others: others.turns ? others.result() : null,
    pricesAsOf,
    overridden: overrides.length,
  };
}
