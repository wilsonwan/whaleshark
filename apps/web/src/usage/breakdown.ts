import { entryOf, type Project } from "../sessions";
import { combine, type Report, type Row } from "./report";

function same(row: Row, projects: readonly Project[]) {
  if ("model" in row) return { key: JSON.stringify([row.agent, row.model]), row };
  if ("session" in row) return { key: JSON.stringify([row.session, row.agent]), row };
  const entry = entryOf(projects, row.project);
  return entry ? { key: entry.id, row: { ...row, name: entry.name } } : { key: row.project, row };
}

/** What several computers told, with each model and each project once. */
export function breakdown(reports: readonly Report[], projects: readonly Project[]): Row[] {
  const groups = new Map<string, Row[]>();
  for (const one of reports.flatMap(({ rows }) => rows)) {
    const { key, row } = same(one, projects);
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups.values()].map((rows) => ({ ...rows[0]!, ...combine(rows) }));
}
