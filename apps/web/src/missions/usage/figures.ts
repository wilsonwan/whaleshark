import type { Result } from "@whaleshark/protocol";
import { plainText } from "../../git";
import type { MissionDetail } from "../../sessions";
import { tokens } from "../../usage/report";
import type { Library } from "../library-store";
import { fileCount } from "../library-words";

export type ProjectUsage = Result<"missions.usage">;
export type Kinds = Pick<ProjectUsage["totals"], "input" | "output" | "cacheRead" | "cacheWrite">;
export type UsedModel = ProjectUsage["coordinator"]["models"][number];

/** The kinds in the order that they are written in for a project. */
export const kinds = ["input", "output", "cacheWrite", "cacheRead"] as const;

export interface UsedRow {
  key: string;
  name: string;
  /** The thread, when it can be opened. */
  opens: string | undefined;
  tokens: bigint;
  /** Such as "12%", or nothing for no tokens. */
  share: string;
  /** What it left in the project, such as "2 files". */
  made: readonly string[];
  figures: Kinds & { models: readonly UsedModel[] };
}

/** A part of a whole in full percent. Nothing for zero, and never "0%" for something. */
export function shareOf(part: bigint, whole: bigint) {
  if (part <= 0n || whole <= 0n) return "";
  const percent = (part * 200n + whole) / (whole * 2n);
  return percent === 0n ? "< 1%" : `${percent}%`;
}

const pullRequests = (count: number) => (count === 1 ? "1 pull request" : `${count} pull requests`);

/** What each thread left: its files in the project and its pull requests. */
export function madeBy(
  files: Library["entries"] | undefined,
  parts: MissionDetail["parts"] | undefined,
) {
  const counts = new Map<string, number>();
  for (const { kind, thread } of files ?? [])
    if (kind !== "folder" && thread) counts.set(thread.id, (counts.get(thread.id) ?? 0) + 1);
  const pulls = new Map((parts ?? []).map(({ id, pullRequests: all }) => [id, all.length]));
  return (thread: string) => {
    const [made, asked] = [counts.get(thread) ?? 0, pulls.get(thread) ?? 0];
    return [...(made ? [fileCount(made)] : []), ...(asked ? [pullRequests(asked)] : [])];
  };
}

/** The coordinator first, then the threads as the server sends them, then what is left. */
export function usedRows(
  { totals, coordinator, threads, others }: ProjectUsage,
  made: (thread: string) => readonly string[],
  canOpen: boolean,
): UsedRow[] {
  const all = tokens(totals);
  const row = (figures: UsedRow["figures"], fields: Partial<UsedRow> & { key: string }) => {
    const used = tokens(figures);
    return {
      name: "",
      opens: undefined,
      made: [],
      tokens: used,
      share: shareOf(used, all),
      figures,
      ...fields,
    };
  };
  return [
    row(coordinator, { key: "coordinator", name: "Coordinator" }),
    ...threads.map((thread) =>
      row(thread, {
        key: thread.id,
        name: plainText(thread.title),
        opens: canOpen && thread.session !== null ? thread.id : undefined,
        made: made(thread.id),
      }),
    ),
    ...(others
      ? [
          row(
            { ...others, models: [] },
            { key: "others", name: "Threads that are not in the plan any more" },
          ),
        ]
      : []),
  ];
}

export const hasUsedThread = ({ threads, others }: ProjectUsage) =>
  [...threads, ...(others ? [others] : [])].some((figures) => tokens(figures) > 0n);
