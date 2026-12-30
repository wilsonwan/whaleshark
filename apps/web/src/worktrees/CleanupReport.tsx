import { maxTitleLength } from "@whaleshark/protocol";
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

export type Choice = "remove" | "delete" | "keep";

export function CleanupReport({
  plan,
  choices,
  change,
  removing,
  results,
}: {
  plan: CleanupPlan;
  choices: ReadonlyMap<string, Choice>;
  change: (id: string, choice: Choice) => void;
  removing: boolean;
  results?: ReadonlyMap<string, CleanupResult>;
}) {
  const state = useSourceState();
  const sessions = new Map(state?.sessions.map((session) => [session.id, session]));
  const name = (id: string) => sessions.get(id) ?? plan.names?.get(id);
  const title = ({ session, branch }: { session: string; branch: string }) =>
    Array.from(name(session)?.title.slice(0, maxTitleLength * 2) ?? "")
      .slice(0, maxTitleLength)
      .join("") || branch;
  const frozen = removing || !!results;
  const proposals = plan.proposed.toSorted(
    (a, b) => Number(a.why === "idle") - Number(b.why === "idle"),
  );
  return (
    <div className="flex flex-col gap-3 wrap-anywhere">
      {proposals.length === 0 ? (
        <p>No worktree is ready to clean up.</p>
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
                      ) : result ? (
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
          <h3 className="font-semibold">Not proposed ({plan.skippedCount})</h3>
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
