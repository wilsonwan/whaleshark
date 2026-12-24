import { maxExportHours, type ReportRange } from "@whaleshark/protocol";
import type { SettingsTarget } from "../settings";
import { canExport, type Reading } from "./reading";

const hour = 3_600_000;

function hoursOf(range: ReportRange, { report }: Reading, now: number): number {
  if (range === "day") return 24;
  if (range === "week" || !report) return maxExportHours;
  return Math.min(maxExportHours, Math.max(1, Math.ceil((now - report.from) / hour)));
}

export const fileName = (now: number) =>
  `whaleshark-record-${new Date(now).toLocaleDateString("sv-SE")}.jsonl`;

/** The exported records of the computers one after the other, and the names of those left out. */
export async function exportAll(
  readings: readonly Reading[],
  range: ReportRange,
  now: number,
): Promise<{ text: string; missing: SettingsTarget[] }> {
  const parts = await Promise.all(
    readings
      .filter(({ standing }) => standing !== "off")
      .map(async (reading) => {
        const { target } = reading;
        if (!canExport(target)) return { target };
        const outcome = await target.source.exportRecord(hoursOf(range, reading, now));
        if (outcome.ok) return { target, text: outcome.value.text };
        return outcome.failure.code === "not_found" ? undefined : { target };
      }),
  );
  const found = parts.filter((part) => part !== undefined);
  return {
    text: found.flatMap(({ text }) => (text === undefined ? [] : [`${text.trimEnd()}\n`])).join(""),
    missing: found.flatMap(({ target, text }) => (text === undefined ? [target] : [])),
  };
}
