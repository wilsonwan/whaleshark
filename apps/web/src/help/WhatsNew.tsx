import { useEffect, useState } from "react";
import { useDesktop } from "../connection";
import { Markdown } from "../markdown";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import type { NotesFailure, ReleaseNotes } from "./desktop";
import { closeHelp, focusAfterHelp } from "./dialogs";
import { openPage, releasePage, releases } from "./links";
import { markNotesRead } from "./notes";

const failureText: Record<NotesFailure, string> = {
  development: "This is your own build, not a release, so it has no release notes.",
  offline: "The release notes could not be loaded: no connection to GitHub.",
  missing: "GitHub has no release for this version.",
  unreadable: "The release notes could not be read.",
};
const retried: readonly NotesFailure[] = ["offline", "unreadable"];

function Notes({ found, retry }: { found: ReleaseNotes | null; retry: () => void }) {
  if (!found)
    return (
      <p role="status" className="text-muted">
        Loading the release notes…
      </p>
    );
  if ("failure" in found)
    return (
      <div className="flex flex-col items-start gap-3">
        <p role="status">{failureText[found.failure]}</p>
        {retried.includes(found.failure) && <Button onClick={retry}>Retry</Button>}
      </div>
    );
  if (!found.notes.trim()) return <p role="status">This release has no notes.</p>;
  return (
    <div role="region" aria-label="Release notes" tabIndex={0} className="min-w-0">
      <Markdown text={found.notes} reveal />
    </div>
  );
}

export function WhatsNew() {
  const { app, releaseNotes } = useDesktop();
  const version = app?.version;
  const [found, setFound] = useState<ReleaseNotes | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (version) markNotesRead(version);
  }, [version]);
  useEffect(() => {
    let left = false;
    void releaseNotes?.read().then((reply) => {
      if (!left) setFound(reply);
    });
    return () => {
      left = true;
    };
  }, [releaseNotes, attempt]);
  const released =
    version && !(found && "failure" in found && ["development", "missing"].includes(found.failure));
  return (
    <Dialog
      open
      size="large"
      title={version ? `What's new in ${version}` : "What's new"}
      finalFocus={focusAfterHelp}
      onOpenChange={(open) => !open && closeHelp()}
      footer={
        <Button onClick={() => openPage(released ? releasePage(version) : releases)}>
          {released ? "Open the release page" : "Open the releases page"}
        </Button>
      }
    >
      {releaseNotes ? (
        <Notes
          found={found}
          retry={() => {
            setFound(null);
            setAttempt(attempt + 1);
          }}
        />
      ) : (
        <p role="status">
          A browser does not know which version of Whaleshark this is, so it cannot show its release
          notes.
        </p>
      )}
    </Dialog>
  );
}
