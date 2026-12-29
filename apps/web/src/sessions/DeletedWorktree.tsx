import type { Result } from "@whaleshark/protocol";
import { PathText } from "../git";
import { Checkbox } from "../ui/Checkbox";

type Worktree = NonNullable<Result<"sessions.privateFiles">["worktree"]>;

/** The server counts at most this many commits. */
const mostCommits = 1000;

const counted = (count: number, one: string) =>
  count === 1 ? `1 ${one}` : `${count.toLocaleString("en-US")} ${one}s`;
const commitsOf = (count: number) =>
  count >= mostCommits ? "1,000 or more commits" : counted(count, "commit");
const are = (count: number) => (count === 1 ? "is" : "are");

/** What a removal takes to happen, or undefined where the worktree stays or is gone. */
function removalOf({ state, fingerprint, commits }: Worktree) {
  if (state !== "removable" || fingerprint === undefined || commits === undefined) return undefined;
  return { fingerprint, commits };
}

function Fate({ worktree }: { worktree: Worktree }) {
  const { state, files, commits = 0, message } = worktree;
  const removal = removalOf(worktree);
  if (removal)
    return (
      "The worktree stays unless you remove it too. Nothing in it is changed" +
      (removal.commits === 0
        ? ", and its commits are also elsewhere."
        : `. ${commitsOf(removal.commits)} ${are(removal.commits)} only on this branch, so the branch stays.`)
    );
  if (state === "changes" && files !== undefined)
    return (
      `${counted(files, "file")} in the worktree ${files === 1 ? "has" : "have"} changes that are nowhere else, so the worktree stays.` +
      (commits === 0 ? "" : ` ${commitsOf(commits)} ${are(commits)} also only there.`)
    );
  if (state === "shared") return "Another session uses this worktree, so it stays.";
  if (state === "missing")
    return "The worktree’s folder is already gone. Nothing is removed from the disk.";
  return (
    <>
      The worktree stays.
      {state === "kept" && message && (
        <>
          {" "}
          <PathText text={message} />
        </>
      )}
    </>
  );
}

/** What becomes of a session's worktree when the session is deleted, in the question about it. */
export function DeletedWorktree({
  worktree,
  remove,
  onRemove,
}: {
  worktree: Worktree;
  /** The fingerprint of the removal that the person chose. */
  remove: string | undefined;
  onRemove: (fingerprint: string | undefined) => void;
}) {
  const removal = removalOf(worktree);
  return (
    <>
      <p className="wrap-anywhere">
        Worktree on the branch <PathText text={worktree.branch} />
      </p>
      <p className="font-code wrap-anywhere select-text">
        <PathText text={worktree.folder} />
      </p>
      <p className="wrap-anywhere">
        <Fate worktree={worktree} />
      </p>
      {removal && (
        <Checkbox
          label="Also remove the worktree"
          description="The folder is deleted from the disk, with the files that Git ignores in it, such as installed packages."
          checked={remove !== undefined}
          onCheckedChange={(on) => onRemove(on ? removal.fingerprint : undefined)}
        />
      )}
    </>
  );
}
