import type { Session } from "../sessions";
import { failed } from "./results";
import type { Detail, Row } from "./source";

export const filters = {
  all: "All",
  on: "On",
  off: "Off",
  failed: "Last run failed",
} as const;
export type Filter = keyof typeof filters;

/** Whether a row shows under the filter and search. A row whose name is not read yet shows only without a search. */
export function shown(
  row: Row,
  detail: Detail | undefined,
  filter: Filter,
  query: string,
  latest?: Session,
) {
  const { enabled, lastRun } = row.data;
  if (filter === "on" && !enabled) return false;
  if (filter === "off" && enabled) return false;
  if (filter === "failed" && !failed(lastRun, latest)) return false;
  const words = query.trim().toLocaleLowerCase();
  if (!words) return true;
  const text = detail?.name.toLocaleLowerCase() ?? "";
  return words.split(/\s+/).every((word) => text.includes(word));
}
