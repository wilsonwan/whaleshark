import type { Model } from "../sessions";

export function ModelNotes({ model }: { model?: Model }) {
  const date = model?.retirementDate;
  const note = model?.retentionNote;
  if (!date && !note) return null;
  const past = date && date < new Date().toISOString().slice(0, 10);
  return (
    <span className="block text-meta font-normal whitespace-normal text-muted wrap-anywhere">
      {[date && (past ? "Retirement was scheduled for " : "Retirement scheduled for ") + date, note]
        .filter(Boolean)
        .join(" · ")}
    </span>
  );
}
