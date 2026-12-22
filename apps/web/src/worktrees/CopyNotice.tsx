import type { Copied } from "../sessions/data";
import { useDraft } from "../composer/drafts";
import { PathText } from "../git/PathText";
import { Button } from "../ui/Button";

const reasons = new Map([
  ["link", "symbolic link"],
  ["outside", "outside the project"],
  ["exists", "already exists"],
  ["not_ignored", "not ignored"],
  ["unreadable", "unreadable"],
]);
const limits = new Map([
  ["files", "1,000 files"],
  ["bytes", "100 MiB"],
  ["time", "30 seconds"],
]);

export function CopyNotice({ session }: { session: string }) {
  const { draft, copied } = useDraft(session);
  if (!copied) return null;
  return <CopyReport copied={copied} dismiss={() => draft.update({ copied: undefined })} />;
}
export function CopyReport({ copied, dismiss }: { copied: Copied; dismiss?: () => void }) {
  const shown = copied.skipped.slice(0, 5);
  return (
    <div
      aria-live="polite"
      className="mb-2 max-h-40 overflow-auto rounded-row border border-line p-2 text-small wrap-anywhere"
    >
      <div className="flex items-center justify-between gap-2">
        <p>
          {copied.files} {copied.files === 1 ? "file" : "files"} copied into the worktree.{" "}
          {copied.skippedCount} skipped.
        </p>
        {dismiss && <Button onClick={dismiss}>Dismiss</Button>}
      </div>
      <ul>
        {shown.map(({ path, reason }, index) => (
          <li key={index}>
            <PathText text={path} /> · <PathText text={reasons.get(reason) ?? reason} />
          </li>
        ))}
      </ul>
      {copied.skippedCount > shown.length && (
        <p>{copied.skippedCount - shown.length} more skipped</p>
      )}
      {copied.limit !== null && (
        <p>
          Copy limit reached (<PathText text={limits.get(copied.limit) ?? copied.limit} />
          ).
        </p>
      )}
    </div>
  );
}
