import { useEffect } from "react";
import { giveTitle, renameInHeader, useHeaderRename } from "./header-rename";
import { ArchiveExemption, TitleText } from "./look";
import type { Session } from "./model";
import { TitleField } from "./TitleField";

/** The title of the open session, which is a field while the person renames it. */
export function HeaderTitle({ session }: { session: Session }) {
  const renaming = useHeaderRename() === session.id;
  useEffect(() => () => renameInHeader(null), [session.id]);
  if (!renaming)
    return (
      <>
        {session.neverAutoArchive && (
          <>
            <ArchiveExemption />{" "}
          </>
        )}
        {session.archivedAt !== null && <span className="text-muted">Archived · </span>}
        <TitleText title={session.title} />
      </>
    );
  const close = () => {
    document.querySelector<HTMLElement>("[data-session-menu]")?.focus();
    renameInHeader(null);
  };
  return (
    <span className="flex w-80 max-w-full">
      <TitleField
        title={session.title}
        id={session.id}
        onClose={(left) => (left ? renameInHeader(null) : close())}
        onSave={(text, expected) => giveTitle(session.id, text, expected)}
      />
    </span>
  );
}
