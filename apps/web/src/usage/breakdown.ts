import { joinProjects, type JoinedProject, type Project } from "../sessions";
import { combine, projectLabel, tokens, type Report, type Row } from "./report";

function same(row: Row, projects: Map<string, JoinedProject>) {
  if ("model" in row) return { key: JSON.stringify([row.agent, row.model]), row };
  if ("session" in row) return { key: JSON.stringify([row.session, row.agent]), row };
  const entry = projects.get(row.project);
  return entry ? { key: entry.id, row: { ...row, name: entry.name } } : { key: row.project, row };
}

function grouped(reports: readonly Report[], projects: readonly Project[]) {
  const joined = new Map<string, JoinedProject>();
  if (reports.some((r) => r.rows[0] && "project" in r.rows[0]))
    for (const entry of joinProjects(projects))
      for (const project of entry.projects) joined.set(project.id, entry);
  const groups = new Map<string, Row[]>();
  for (const report of reports)
    for (const one of report.rows) {
      const { key, row } = same(one, joined);
      const group = groups.get(key);
      if (group) group.push(row);
      else groups.set(key, [row]);
    }
  return Array.from(groups, ([key, rows]) => ({
    key,
    row:
      rows.length === 1
        ? rows[0]!
        : {
            ...rows[0]!,
            ...combine(rows),
            ...(rows.some((r) => "model" in r && r.customPrice) && { customPrice: true as const }),
          },
  }));
}

/** What several computers told, with each model and each project once. */
export function breakdown(reports: readonly Report[], projects: readonly Project[]): Row[] {
  return grouped(reports, projects).map(({ row }) => row);
}

export function ranked(reports: readonly Report[], projects: readonly Project[]) {
  const rows = grouped(reports, projects).map(({ key, row }) => ({
    key,
    row,
    name:
      "model" in row
        ? (row.model ?? "Default")
        : "project" in row
          ? projectLabel(row)
          : row.title || "Untitled session",
    agent: "agent" in row ? row.agent : undefined,
    tokens: Number(tokens(row)),
    cost: Number(row.reportedCostMicros) + Number(row.estimatedCostMicros),
  }));
  return {
    cost: rows.toSorted((a, b) => b.cost - a.cost),
    tokens: rows.sort((a, b) => b.tokens - a.tokens),
  };
}

export type BreakdownRow = ReturnType<typeof ranked>["cost"][number];
