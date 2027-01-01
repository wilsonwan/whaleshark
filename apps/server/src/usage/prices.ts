import { fileURLToPath } from "node:url";
import { priceRowsSchema, type PriceRow } from "@whaleshark/protocol";
import { z } from "zod";
import { readBounded } from "../bundle/manifest.ts";

const table = z.strictObject({
  asOf: z.iso.date(),
  rows: priceRowsSchema(1000),
  fastMultipliers: z.record(z.string(), z.int().min(1).max(100)).optional(),
});
declare const WHALESHARK_PRICES: z.output<typeof table>;

export function readPrices(path: string) {
  try {
    const bytes = readBounded(path, 256 * 1024);
    return table.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
  } catch {
    throw new Error("The model price table is missing, too large or invalid.");
  }
}

function shippedPrices() {
  try {
    const table =
      typeof WHALESHARK_PRICES === "undefined"
        ? readPrices(fileURLToPath(new URL("./prices.json", import.meta.url)))
        : WHALESHARK_PRICES;
    return {
      asOf: table.asOf,
      rates: entries(table.rows),
      multipliers: new Map(Object.entries(table.fastMultipliers ?? {})),
    };
  } catch {
    return { asOf: null, rates: [] };
  }
}

function micros(price: number) {
  return BigInt(price.toFixed(6).replace(".", ""));
}

function rates(row: PriceRow, custom: boolean) {
  return {
    custom,
    input: micros(row.input),
    output: micros(row.output),
    cacheRead: micros(row.cacheRead),
    cacheWrite: micros(row.cacheWrite),
  };
}

export type Rates = ReturnType<typeof rates> & { fast?: ReturnType<typeof rates> };

function entries(rows: PriceRow[], custom = false) {
  return rows.map(
    (row) => [`${row.agent ?? ""}:${row.model.toLowerCase()}`, rates(row, custom)] as const,
  );
}

const shipped = shippedPrices();
export const pricesAsOf = shipped.asOf;

export function prices(overrides: PriceRow[]) {
  const index = new Map<string, Rates>([...shipped.rates, ...entries(overrides, true)]);
  for (const [key, price] of index) {
    const multiplier = shipped.multipliers?.get(key.slice(key.indexOf(":") + 1));
    if (!multiplier) continue;
    const factor = BigInt(multiplier);
    index.set(key, {
      ...price,
      fast: {
        custom: price.custom,
        input: price.input * factor,
        output: price.output * factor,
        cacheRead: price.cacheRead * factor,
        cacheWrite: price.cacheWrite * factor,
      },
    });
  }
  return (agent: string, model: string) => {
    const id = model.toLowerCase();
    return index.get(`${agent}:${id}`) ?? index.get(`:${id}`);
  };
}
