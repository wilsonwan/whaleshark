import {
  agentIdSchema,
  modelIdSchema,
  priceEntryName,
  priceOverridesSchema,
  type PriceRow,
} from "@whaleshark/protocol";
import { counts } from "./report";

export type Draft = Record<keyof PriceRow, string>;
export const blank: Draft = {
  agent: "",
  model: "",
  input: "",
  output: "",
  cacheRead: "",
  cacheWrite: "",
};

export function draft(price: PriceRow): Draft {
  return {
    agent: price.agent ?? "",
    model: price.model,
    input: String(price.input),
    output: String(price.output),
    cacheRead: String(price.cacheRead),
    cacheWrite: String(price.cacheWrite),
  };
}

function keyOf({ agent, model }: Draft) {
  return JSON.stringify([agent || null, model.toLowerCase()]);
}

export function mergeDraft(original: Draft[], rows: Draft[], saved: Draft[]) {
  const before = new Map(original.map((row) => [keyOf(row), row]));
  const incoming = new Map(saved.map((row) => [keyOf(row), row]));
  const local = new Set(rows.map(keyOf));
  const merged = rows.flatMap((row) => {
    const key = keyOf(row);
    const latest = incoming.get(key);
    if (JSON.stringify(before.get(key)) !== JSON.stringify(row)) return [row];
    return latest ? [latest] : [];
  });
  for (const [key, row] of incoming) if (!before.has(key) && !local.has(key)) merged.push(row);
  return merged;
}

export function validate(drafts: Draft[]) {
  const errors: Partial<Draft>[] = drafts.map(() => ({}));
  const seen = new Map<string, number>();
  const rows = drafts.map((item, index) => {
    const error = errors[index]!;
    const agent = item.agent || null;
    if (agent && !agentIdSchema.safeParse(agent).success) error.agent = "Choose a valid agent.";
    if (!modelIdSchema.safeParse(item.model).success)
      error.model =
        "Use 1 to 100 printable ASCII characters without spaces, double quotes or backslashes.";
    const key = keyOf(item);
    const previous = seen.get(key);
    if (previous !== undefined)
      error.model = errors[previous]!.model = "This model already has a price for this agent.";
    seen.set(key, index);
    const row: PriceRow = {
      agent,
      model: item.model,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    };
    for (const field of counts) {
      const text = item[field];
      if (!/^\d{1,5}(?:\.\d{1,6})?$/.test(text) || Number(text) > 10000)
        error[field] = "Enter 0 to 10,000 with at most six decimal places.";
      else row[field] = Number(text);
    }
    return row;
  });
  const valid =
    errors.every((error) => !Object.keys(error).length) &&
    priceOverridesSchema.safeParse(rows).success;
  return { errors, rows: valid ? rows : null };
}

/** The names of the prices that differ between two lists, or are in one only. */
export function changedPrices(before: PriceRow[], after: PriceRow[]): string[] {
  const texts = (rows: PriceRow[]) =>
    new Map(rows.map((row) => [priceEntryName(row), JSON.stringify(draft(row))]));
  const [from, to] = [texts(before), texts(after)];
  return [...new Set([...from.keys(), ...to.keys()])].filter(
    (name) => from.get(name) !== to.get(name),
  );
}
