import {
  agentIdSchema,
  modelIdSchema,
  priceEntryName,
  priceOverridesSchema,
  type PriceRow,
  modelAliasesSchema,
  type ModelAlias,
} from "@whaleshark/protocol";
import { counts } from "./report";

export type Draft = Record<keyof PriceRow | "countAs", string>;
export const blank: Draft = {
  countAs: "",
  agent: "",
  model: "",
  input: "",
  output: "",
  cacheRead: "",
  cacheWrite: "",
};

export function draft(price: PriceRow): Draft {
  return {
    countAs: "",
    agent: price.agent ?? "",
    model: price.model,
    input: String(price.input),
    output: String(price.output),
    cacheRead: String(price.cacheRead),
    cacheWrite: String(price.cacheWrite),
  };
}

export function drafts(prices: PriceRow[], aliases: ModelAlias[]) {
  const rows = new Map(prices.map((p) => [priceEntryName(p), draft(p)]));
  for (const alias of aliases) {
    const key = priceEntryName(alias);
    rows.set(key, {
      ...(rows.get(key) ?? blank),
      agent: alias.agent ?? "",
      model: alias.model,
      countAs: alias.countAs,
    });
  }
  return [...rows.values()];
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
    const old = before.get(key);
    if (!old) return [row];
    if (JSON.stringify(old) === JSON.stringify(row)) return latest ? [latest] : [];
    if (!latest) return [row];
    return [
      {
        ...row,
        countAs: row.countAs === old.countAs ? latest.countAs : row.countAs,
        ...(counts.every((field) => row[field] === old[field]) && {
          input: latest.input,
          output: latest.output,
          cacheRead: latest.cacheRead,
          cacheWrite: latest.cacheWrite,
        }),
      },
    ];
  });
  for (const [key, row] of incoming) if (!before.has(key) && !local.has(key)) merged.push(row);
  return merged;
}

export function validate(drafts: Draft[], saved: PriceRow[] = []) {
  const existing = new Map(saved.map((price) => [priceEntryName(price), price]));
  const errors: Partial<Draft>[] = drafts.map(() => ({}));
  const seen = new Map<string, number>();
  const aliases: ModelAlias[] = [];
  const rows: PriceRow[] = [];
  drafts.forEach((item, index) => {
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
    if (item.countAs) {
      if (!modelIdSchema.safeParse(item.countAs).success)
        error.countAs = "Enter a valid model identifier.";
      aliases.push({ agent, model: item.model, countAs: item.countAs });
    }
    const row: PriceRow = {
      agent,
      model: item.model,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    };
    for (const field of counts) {
      const text =
        item[field] || (field === "cacheRead" || field === "cacheWrite" ? item.input : "");
      if (!/^\d{1,5}(?:\.\d{1,6})?$/.test(text) || Number(text) > 10000)
        error[field] = "Enter 0 to 10,000 with at most six decimal places.";
      else row[field] = Number(text);
    }
    if (!item.countAs || counts.every((field) => !error[field])) rows.push(row);
    else {
      const previousPrice = existing.get(priceEntryName(row));
      if (previousPrice) rows.push(previousPrice);
      for (const field of counts) delete error[field];
    }
  });
  if (!modelAliasesSchema.safeParse(aliases).success)
    drafts.forEach((item, i) => {
      if (item.countAs)
        errors[i]!.countAs ??=
          aliases.length > 200 ? "Up to 200 mappings." : "Check for duplicate names or a loop.";
    });
  if (rows.length > 200) errors[errors.length - 1]!.model = "Up to 200 prices.";
  const valid =
    errors.every((error) => !Object.keys(error).length) &&
    priceOverridesSchema.safeParse(rows).success;
  return { errors, aliases, rows: valid ? rows : null };
}

/** The names of the prices that differ between two lists, or are in one only. */
export function changedPrices(
  before: (PriceRow | ModelAlias)[],
  after: (PriceRow | ModelAlias)[],
): string[] {
  const texts = (rows: (PriceRow | ModelAlias)[]) =>
    new Map(
      rows.map((row) => [
        priceEntryName(row),
        JSON.stringify("countAs" in row ? row.countAs : draft(row)),
      ]),
    );
  const [from, to] = [texts(before), texts(after)];
  return [...new Set([...from.keys(), ...to.keys()])].filter(
    (name) => from.get(name) !== to.get(name),
  );
}
