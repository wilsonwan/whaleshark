export interface ModelRow {
  agent: string;
  model: string;
  name: string;
  provider?: string;
}

export interface ModelSection<Row> {
  /** Undefined for the rows that name no provider, which come first. */
  provider: string | undefined;
  rows: Row[];
}

/** With no more models than this, every section opens. The list shows about eight rows at once. */
export const openAllLimit = 8;

/** By provider, in the order each is first listed. Undefined unless the rows name several. */
export function modelSections<Row extends ModelRow>(
  rows: readonly Row[],
): ModelSection<Row>[] | undefined {
  const groups = new Map<string | undefined, Row[]>([[undefined, []]]);
  for (const row of rows) {
    const group = groups.get(row.provider);
    if (group) group.push(row);
    else groups.set(row.provider, [row]);
  }
  if (groups.size < 3) return;
  return Array.from(groups, ([provider, group]) => ({ provider, rows: group })).filter(
    (section) => section.rows.length > 0,
  );
}

function nameRank(text: string, query: string) {
  if (text === query) return 0;
  if (text.startsWith(query)) return 1;
  if (text.includes(" " + query)) return 2;
  return text.includes(query) ? 3 : undefined;
}

/**
 * The rows that hold every word of the query in their name, provider or id. A match in the name
 * comes before one in the provider, and equal matches keep their order.
 */
export function searchModels<Row extends ModelRow>(rows: readonly Row[], text: string): Row[] {
  const query = text.trim().toLowerCase();
  if (!query) return [...rows];
  const words = query.split(/\s+/);
  return rows
    .flatMap((row) => {
      const name = row.name.toLowerCase();
      const provider = row.provider?.toLowerCase() ?? "";
      const all = [name, provider, row.model.toLowerCase()];
      if (!words.every((word) => all.some((field) => field.includes(word)))) return [];
      const inProvider = nameRank(provider, query);
      const rank =
        nameRank(name, query) ??
        (name.includes(words[0]!) ? 4 : inProvider === undefined ? 9 : 5 + inProvider);
      return [{ row, rank }];
    })
    .sort((a, b) => a.rank - b.rank)
    .map(({ row }) => row);
}
