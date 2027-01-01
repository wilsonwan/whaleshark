import { type SummaryRow } from "@whaleshark/protocol";
import { readSavedSetting, writeSavedSetting } from "../saved-settings";

export function showSummaryRows(...ids: SummaryRow[]) {
  setSummaryRows(true, ...ids);
}

export function setSummaryRows(visible: boolean, ...ids: SummaryRow[]) {
  const shown = new Set<string>(ids);
  writeSavedSetting(
    "session.summaryLayout",
    readSavedSetting("session.summaryLayout").map((section) => ({
      ...section,
      rows: section.rows.map((row) => (shown.has(row.id) ? { ...row, shown: visible } : row)),
    })),
  );
}
