import { DiffView } from "../diff";
import { Button } from "../ui/Button";
import { lineCountsText, hiddenDiffText } from "./model";
import { PathText } from "./PathText";
import { plainText, splitPath } from "./paths";
import type { GitSnapshot, GitStore } from "./store";
import { UpdateAfter } from "../connection";

function Counts({ added, removed }: { added: number | null; removed: number | null }) {
  const text = lineCountsText(added, removed);
  return text === null ? null : <span className="shrink-0 text-muted">{text}</span>;
}

export function GitDiff({ store, snapshot }: { store: GitStore; snapshot: GitSnapshot }) {
  const { chosen, diff } = snapshot;
  if (!chosen) return null;
  const counts =
    diff.kind === "shown" && (diff.content.kind === "lines" || diff.content.kind === "hidden") ? (
      <Counts added={diff.content.added} removed={diff.content.removed} />
    ) : null;
  return (
    <section aria-label="Diff" className="flex min-h-0 flex-1 flex-col ">
      <div className="flex shrink-0 items-center gap-2 px-3 py-1.5 text-small">
        <span className="min-w-0 flex-1 truncate font-medium">
          <PathText text={chosen.path} />
        </span>
        {counts}
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {diff.kind === "loading" ? (
          <p role="status" className="px-3 py-2 text-muted">
            Loading the diff
          </p>
        ) : null}
        {diff.kind === "failed" ? (
          <div className="flex flex-col items-start gap-2 px-3 py-2">
            <p className="text-error">{diff.failure.message}</p>
            <UpdateAfter failure={diff.failure} updated={store.retryDiff} />
            <Button onClick={store.retryDiff}>Try again</Button>
          </div>
        ) : null}
        {diff.kind === "no-change" ? (
          <p className="px-3 py-2 text-muted">
            <PathText text={splitPath(chosen.path).name} /> has no changes here now.
          </p>
        ) : null}
        {diff.kind === "shown" && diff.content.mode ? (
          <p className="px-3 py-2 text-muted">{diff.content.mode}</p>
        ) : null}
        {diff.kind === "shown" && diff.content.kind === "lines" ? (
          <DiffView
            path={plainText(chosen.path)}
            hunks={diff.content.hunks}
            linesOmitted={diff.content.linesOmitted}
          />
        ) : null}
        {diff.kind === "shown" && diff.content.kind === "hidden" ? (
          <p className="px-3 py-2 text-muted">{hiddenDiffText[diff.content.reason]}</p>
        ) : null}
        {diff.kind === "shown" && diff.content.kind === "empty" ? (
          <p className="px-3 py-2 text-muted">
            {diff.content.change === "added"
              ? "An empty file is added."
              : "An empty file is deleted."}
          </p>
        ) : null}
        {diff.kind === "shown" && diff.content.kind === "renamed" ? (
          <p className="px-3 py-2 text-muted">
            Renamed from <PathText text={diff.content.oldPath} />, with no changes to its lines.
          </p>
        ) : null}
      </div>
    </section>
  );
}
