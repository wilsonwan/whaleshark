import { fileURLToPath } from "node:url";
import { priceRowsSchema, type PriceRow } from "@whaleshark/protocol";
import { z } from "zod";
import { readBounded } from "../bundle/manifest.ts";

const table = z.strictObject({ asOf: z.iso.date(), rows: priceRowsSchema(1000) });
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
    return { asOf: table.asOf, rates: entries(table.rows) };
  } catch {
    return { asOf: null, rates: [] };
  }
}

function micros(price: number) {
  return BigInt(price.toFixed(6).replace(".", ""));
}

function rates(row: PriceRow) {
  return {
    input: micros(row.input),
    output: micros(row.output),
    cacheRead: micros(row.cacheRead),
    cacheWrite: micros(row.cacheWrite),
  };
}

export type Rates = ReturnType<typeof rates>;

function entries(rows: PriceRow[]) {
  return rows.map((row) => [`${row.agent ?? ""}:${row.model.toLowerCase()}`, rates(row)] as const);
}

const shipped = shippedPrices();
export const pricesAsOf = shipped.asOf;

export function prices(overrides: PriceRow[]) {
  const index = new Map([...shipped.rates, ...entries(overrides)]);
  return (agent: string, model: string) => {
    const id = model.toLowerCase();
    return index.get(`${agent}:${id}`) ?? index.get(`:${id}`);
  };
}
