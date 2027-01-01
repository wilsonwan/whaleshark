import { maxTitleLength, type Result } from "@whaleshark/protocol";
import { PathText } from "../git/PathText";
import { plainText } from "../git/paths";
import { projectName, useSourceState, type CleanupPlan, type CleanupResult } from "../sessions";
import { Checkbox } from "../ui/Checkbox";

type Proposal = CleanupPlan["proposed"][number];

const reasons: Record<Exclude<CleanupPlan["skipped"][number]["reason"], "terminal">, string> = {
  working: "Working or needs you",
  starting: "Starting",
  recent: "Used in the last hour",
  changes: "Uncommitted changes",
  operation: "Git operation in progress",
  locked: "Worktree locked",
  submodules: "Checked-out submodule",
  not_on_branch: "HEAD is off the recorded branch",
  nested_repository: "Nested repository",
  check_failed: "Check failed",
  not_checked: "Not checked this time",
};

function Evidence({ item }: { item: Proposal }) {
  if (item.why === "idle")
    return <>Last used {new Date(item.evidence.lastUsed).toLocaleString()}</>;
  return item.evidence.kind === "git" ? (
    <>
      Merged into <PathText text={item.evidence.ref} />
    </>
  ) : (
    <>Pull request #{item.evidence.number} merged</>
  );
}

function ResultText({ result }: { result: CleanupResult }) {
  switch (result.outcome) {
    case "removed":
      return (
        <>
          <p>Removed</p>
          <p>{result.branchDeleted ? "Branch deleted" : "Branch not deleted"}</p>
          {result.folderLeft && <p className="text-error">Files remain at the worktree path.</p>}
        </>
      );
    case "changed":
      return <>Changed since the check. Make the plan again</>;
    case "refused":
      return (
        <>
          Not removed. <PathText text={result.message} />
        </>
      );
    case "not_started":
      return <>Not started. Time ran out</>;
  }
}

export type ReviewResult = CleanupResult | Result<"worktrees.cleanCaches">["results"][number];
export type Choice = "remove" | "delete" | "keep" | "cache";

function size(bytes: number) {
  return (bytes / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 2 }) + " MB";
}

function CacheOutcome({ result }: { result?: ReviewResult }) {
  if (!result) return <>The outcome is unknown.</>;
  if (result.outcome === "refused") return <PathText text={result.message} />;
  if (result.outcome === "cleaned")
    return (
      <>
        Cleaned <PathText text={result.paths.join(", ")} /> · {size(result.bytes)} recovered.{" "}
        {result.message && <PathText text={result.message} />}
      </>
    );
  return <ResultText result={result} />;
}

export function CleanupReport({
  supportsCaches,
  plan,
  choices,
  change,
  removing,
  results,
}: {
  plan: CleanupPlan;
  supportsCaches: boolean;
  choices: ReadonlyMap<string, Choice>;
  change: (id: string, choice: Choice) => void;
  removing: boolean;
  results?: ReadonlyMap<string, ReviewResult>;
}) {
  const state = useSourceState();
  const sessions = new Map(state?.sessions.map((session) => [session.id, session]));
  const name = (id: string) => sessions.get(id) ?? plan.names?.get(id);
  const title = ({ session, branch }: { session: string; branch: string }) =>
    Array.from(name(session)?.title.slice(0, maxTitleLength * 2) ?? "")
      .slice(0, maxTitleLength)
      .join("") || branch;
  const frozen = removing || !!results;
  const hasCaches = supportsCaches && plan.skipped.some((item) => item.caches);
  const cleaning = [...choices.values()].includes("cache");
  const saved =
    results &&
    [...results.values()].reduce(
      (sum, item) => (item.outcome === "cleaned" ? sum + item.bytes : sum),
      0,
    );
  const proposals = plan.proposed.toSorted(
    (a, b) => Number(a.why === "idle") - Number(b.why === "idle"),
  );
  return (
    <div className="flex flex-col gap-3 wrap-anywhere">
      {proposals.length === 0 ? (
        !hasCaches && <p>No worktree is ready to clean up.</p>
      ) : (
        <>
          <p>
            Idle after {plan.idleDays} {plan.idleDays === 1 ? "day" : "days"}. This check never
            fetches. Local refs may be stale.
          </p>
          <p>
            Removal takes the whole worktree, including ignored files outside the folder's copy
            list. It can close the agent even if a later check stops removal. Session history stays.
          </p>
          <ul className="flex flex-col gap-3">
            {proposals.map((item) => {
              const { session, branch, unpushed } = item;
              const choice = choices.get(session);
              const selected = choice !== "keep";
              const result = results?.get(session);
              const project = name(session)?.project;
              const label = title(item);
              return (
                <li
                  key={session}
                  className="flex flex-col gap-1 rounded-row border border-line p-3"
                >
                  <Checkbox
                    label={
                      <>
                        Remove the worktree of <PathText text={label} />
                      </>
                    }
                    aria-label={"Remove the worktree of " + plainText(label)}
                    description={
                      <PathText text={project ? projectName(state, project) : "Unknown folder"} />
                    }
                    checked={selected}
                    disabled={frozen}
                    onCheckedChange={(checked) => change(session, checked ? "remove" : "keep")}
                  />
                  <p className="font-code text-code">
                    <PathText text={branch} /> · <PathText text={item.folder} />
                  </p>
                  <p>
                    <Evidence item={item} />
                  </p>
                  {!item.present && <p>The folder is already gone. Removal clears the record.</p>}
                  {item.branchKept && unpushed ? (
                    <>
                      <p>
                        The branch stays by default. Unpushed commits on no other local or
                        remote-tracking branch ({unpushed.more ? "more than 1,000" : unpushed.count}
                        )
                      </p>
                      <ul className="list-inside list-disc">
                        {unpushed.commits.map(({ id, subject }) => (
                          <li key={id}>
                            <PathText text={subject} />
                          </li>
                        ))}
                      </ul>
                      <Checkbox
                        label={
                          <>
                            Also delete the branch <PathText text={branch} />
                          </>
                        }
                        aria-label={"Also delete the branch " + plainText(branch)}
                        description="Deleting it can lose these commits."
                        checked={choice === "delete"}
                        disabled={frozen || !selected}
                        onCheckedChange={(checked) =>
                          change(session, checked ? "delete" : "remove")
                        }
                      />
                    </>
                  ) : (
                    !results && <p>The server will try to delete the branch if it still exists.</p>
                  )}
                  {selected && (
                    <div aria-live="polite" className="font-medium">
                      {removing ? (
                        "Removing…"
                      ) : result &&
                        result.outcome !== "cleaned" &&
                        (result.outcome !== "refused" || "code" in result) ? (
                        <ResultText result={result} />
                      ) : (
                        results && "The outcome is unknown."
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {plan.forge === "unreachable" && (
        <p>
          <PathText text={plan.forgeMessage!} /> A recently merged pull request may be missing.
        </p>
      )}
      {plan.skippedCount > 0 && (
        <section>
          <h3 className="font-semibold">
            {hasCaches ? "Kept" : "Not proposed"} ({plan.skippedCount})
          </h3>
          {hasCaches && (
            <p>
              Cleaning keeps your local changes, worktree and branch. You may need to reinstall
              packages. A compressed recovery copy stays on the server. Choose either cleanup or
              removal per review.
            </p>
          )}
          {cleaning && (
            <p role="status">
              {removing
                ? "Cleaning packages and caches…"
                : results
                  ? "Cleanup finished · " + size(saved ?? 0) + " recovered in total"
                  : "Ready to clean"}
            </p>
          )}
          {plan.skippedCount > plan.skipped.length && <p>Showing {plan.skipped.length}</p>}
          <ul className="divide-y divide-line">
            {plan.skipped.map((item) => (
              <li key={item.session} className="py-2">
                <PathText text={title(item)} /> · <PathText text={item.branch} /> ·{" "}
                {item.reason === "terminal" ? (
                  <PathText text={item.message} />
                ) : (
                  reasons[item.reason]
                )}
                {supportsCaches && item.caches && (
                  <div className="my-2 flex flex-col gap-1">
                    <Checkbox
                      label="Clean packages and caches"
                      aria-label={"Clean packages and caches for " + plainText(title(item))}
                      description={"Estimated size " + size(item.caches.bytes)}
                      disabled={frozen}
                      checked={choices.get(item.session) === "cache"}
                      onCheckedChange={(checked) =>
                        change(item.session, checked ? "cache" : "keep")
                      }
                    />
                    {item.caches.paths.map((path) => (
                      <p key={path} className="font-code text-code">
                        <PathText text={path} />
                      </p>
                    ))}
                    {results && choices.get(item.session) === "cache" && (
                      <p>
                        <CacheOutcome result={results.get(item.session)} />
                      </p>
                    )}
                  </div>
                )}
                {(item.reason === "nested_repository" || item.reason === "check_failed") && (
                  <>
                    {" "}
                    · <PathText text={item.message} />
                  </>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
