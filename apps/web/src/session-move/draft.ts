import {
  hideKeys,
  mediaPageBytes,
  moveProposalsFeature,
  legacyAttachmentLimits,
} from "@whaleshark/protocol";
import { commentsOf, placeName } from "../changes";
import { pendingMarks } from "../browser";
import {
  attachmentLimit,
  draftFor,
  moveDraft,
  joinExcerpts,
  uploaded,
  withUploadSlot,
  type Draft,
  type Chip,
  type Excerpt,
} from "../composer";
import { hasFeature, type Session, type SessionSource } from "../sessions";

export function hasNotes(id: string) {
  return commentsOf(id).waiting().length > 0 || pendingMarks(id).length > 0;
}

/** A move carries files within the limits every server takes, whatever the destination allows. */
function fits(chip: Chip, others: readonly Chip[]) {
  const { imageBytes, fileBytes } = legacyAttachmentLimits;
  return (
    chip.state === "ready" &&
    chip.file.size <= (chip.file.kind === "image" ? imageBytes : fileBytes) &&
    !attachmentLimit(others, chip.file.size, legacyAttachmentLimits)
  );
}

export function draftSummary(draft: Draft, id: string, modern: boolean) {
  const files = draft.read().chips.filter((c) => !c.paste);
  const carry: Chip[] = [];
  const left: string[] = [];
  for (const chip of files) {
    if (modern && fits(chip, carry)) carry.push(chip);
    else left.push(chip.file.name);
  }
  return [
    draft.occupied && "Draft text follows on this device.",
    hasNotes(id) &&
      (modern
        ? "Waiting comments and page notes follow as excerpts."
        : "Waiting comments and page notes stay here."),
    carry.length && "Ready files follow if available (50 MiB per message).",
    left.length && "Files staying here · " + left.join(", "),
  ]
    .filter(Boolean)
    .join(" ");
}

const copying = new WeakSet<Draft>();
async function copyFiles(
  sender: SessionSource,
  receiver: SessionSource,
  from: Draft,
  to: Draft,
  project: string,
) {
  if (copying.has(from)) return;
  copying.add(from);
  try {
    for (const chip of from.read().chips) {
      if (chip.paste || chip.state !== "ready" || !fits(chip, to.read().chips)) continue;
      const file = chip.file;
      const bytes = new Uint8Array(file.size);
      let offset = 0;
      while (offset < file.size) {
        const length = Math.min(mediaPageBytes, file.size - offset);
        const page = await sender.readMedia(
          { attachment: file.id },
          { offset, length, version: file.id },
        );
        if (!page.ok || page.value.size !== file.size || page.value.bytes.length !== length) break;
        bytes.set(page.value.bytes, offset);
        offset += length;
      }
      if (offset !== file.size) continue;
      const signal = new AbortController().signal;
      const result = await withUploadSlot(receiver, signal, () =>
        file.kind === "audio"
          ? receiver.uploadRecording(file.name, bytes, signal)
          : receiver.upload(file.name, bytes, signal, file.kind === "file"),
      );
      if (
        !result.ok ||
        result.value.id === file.id ||
        !from.read().chips.includes(chip) ||
        !fits(chip, to.read().chips)
      )
        continue;
      const next = [...to.read().chips, ...uploaded([{ ...result.value, note: file.note }])];
      to.update({ chips: next }, undefined, project);
      if (to.savingFailed) return;
      from.update({ chips: from.read().chips.filter((c) => c !== chip) });
    }
  } finally {
    copying.delete(from);
    const left = from.read().chips.filter((c) => !c.paste);
    to.update(
      {
        note: left.length
          ? left.map((c) => c.file.name).join(", ") +
            " stayed in the original session. Open the moved-from link to return."
          : undefined,
      },
      undefined,
      project,
    );
  }
}

export function followDraft(source: SessionSource, row: Session, next: Session) {
  const from = draftFor(row.id, row.machine);
  const to = draftFor(next.id, next.machine);
  const sender = source.forMachine?.(row.machine);
  const receiver = source.forMachine?.(next.machine);
  moveDraft(from, to, next.project);
  if (
    !sender ||
    !receiver ||
    !hasFeature(sender.getConnection(), moveProposalsFeature) ||
    !hasFeature(receiver.getConnection(), moveProposalsFeature) ||
    to.savingFailed
  )
    return;
  const comments = commentsOf(row.id);
  const waiting = comments.waiting();
  const marks = pendingMarks(row.id);
  const notes: Excerpt[] = marks.map(({ mark, text }) => {
    const picked = mark.elements.map(({ role, selector, text: label }) => ({
      role,
      selector,
      text: label,
    }));
    const address = new URL(mark.address);
    return {
      kind: "cited",
      source: hideKeys(address.origin + address.pathname),
      text: hideKeys(JSON.stringify(picked.length === 1 ? picked[0] : picked)),
      comment: text,
    };
  });
  for (const line of waiting)
    notes.push({ kind: "cited", source: placeName(line), text: line.code, comment: line.text });
  if (notes.length) {
    to.update({ excerpts: joinExcerpts(to.read().excerpts, notes) }, undefined, next.project);
    if (!to.savingFailed) {
      if (waiting.length) comments.sent(waiting);
      for (const mark of marks) mark.finish();
    }
  }
  if (from.read().chips.length) void copyFiles(sender, receiver, from, to, next.project);
}
