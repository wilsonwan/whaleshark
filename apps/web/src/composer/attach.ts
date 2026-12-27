import { maxMessageAttachments } from "@whaleshark/protocol";
import { useCallback } from "react";
import { capabilitiesOf, ensureAgents, useCapabilities } from "../new-session";
import { ready, type Session, type SessionSource, useConnection, useSource } from "../sessions";
import { addFiles, fileKind } from "./attachments";
import { activeRecording, sendsWhenReady } from "./dictate";
import { type Draft, isCurrentDraft, machineOf, sessionDraft, usableChips } from "./drafts";
import { focusComposer } from "./focus";

/**
 * Returns null when attachments are unavailable. The callback reports whether the draft accepted
 * the file for upload. The message box shows `missing` when the file promise rejects.
 */
export function useAttach(
  session: Session,
): ((file: Promise<File>, missing: string, note?: string) => Promise<boolean>) | null {
  const current = useSource();
  const source = current.forMachine?.(session.machine) ?? current;
  const connection = useConnection();
  const capabilities = useCapabilities(source, session.agent);
  const canAttach =
    session.archivedAt === null &&
    capabilities.images &&
    (!source.forMachine || connection.source !== "server" || connection.live);
  const { id } = session;
  const attach = useCallback(
    async (file: Promise<File>, missing: string, note?: string) => {
      const draft = sessionDraft(source, id);
      const taken = await file.catch(() => null);
      if (draft.read().taking) return false;
      const failure = taken
        ? addFiles(source, draft, [taken], capabilities, undefined, note)
        : missing;
      draft.update({ failure: failure || null });
      if (failure) return false;
      focusComposer(id, "end");
      return true;
    },
    [source, id, capabilities],
  );
  return canAttach ? attach : null;
}

function available(draft: Draft) {
  return !draft.read().taking && !activeRecording(draft) && !sendsWhenReady(draft.read().dictation);
}

export function canDropFiles(source: SessionSource, session: Session, items: DataTransferItemList) {
  if (session.archivedAt !== null || !ready(source.getConnection())) return false;
  const draft = sessionDraft(source, session.id);
  const hasRoom = () =>
    available(draft) && usableChips(draft.read().chips).length < maxMessageAttachments;
  if (!hasRoom()) return false;
  const kinds = Array.from(items ?? [])
    .filter((item) => item.kind === "file")
    .map((item) => fileKind(item.type));
  const accepts = () => {
    if (!ready(source.getConnection()) || !hasRoom()) return false;
    const { images, files } = capabilitiesOf(source, session.agent);
    return kinds.length
      ? kinds.some((kind) => (kind === "image" ? images : files))
      : images || files;
  };
  return ensureAgents(source)?.then(accepts) ?? accepts();
}

export async function dropFiles(source: SessionSource, session: Session, files: File[]) {
  const { id } = session;
  const machine = machineOf(source.getConnection());
  const draft = sessionDraft(source, id);
  if (!available(draft)) return;
  focusComposer(id, "end");
  if (session.archivedAt === null && ready(source.getConnection())) {
    const pending = ensureAgents(source);
    if (pending) await pending;
  }
  if (!isCurrentDraft(machine, id, draft) || machineOf(source.getConnection()) !== machine) return;
  const current = source.getState()?.sessions.find((row) => row.id === id);
  if (!current || !available(draft)) return;
  const name =
    source.getState()?.machines.find((row) => row.id === session.machine)?.name ?? "This computer";
  const failure =
    current.archivedAt !== null
      ? "This session is archived."
      : !ready(source.getConnection())
        ? name + " is not connected. Attach files when it is."
        : addFiles(source, draft, files, capabilitiesOf(source, current.agent));
  draft.update({ failure: failure || null });
}
