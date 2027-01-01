import { useRef, useState } from "react";
import type { ForgePullRequest, StackStep } from "@whaleshark/protocol";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Revealed } from "../ui/Revealed";
import { invalidateForgeAnswers } from "./all-reads";
import { account } from "./identity";
import { repositoryKey } from "./navigation";
import { useForge } from "./reads";
import type { Request } from "./source";

export interface StackProps {
  pull: ForgePullRequest;
  repo: Request<"mergeStack">["repository"];
  refresh: () => void;
  stale: boolean;
}
type State =
  | { kind: "loading" }
  | { kind: "confirm"; input: Request<"mergeStack"> }
  | { kind: "running" }
  | { kind: "report"; steps?: StackStep[]; error?: string };

export function StackMerge({ pull, repo, refresh, stale }: StackProps) {
  const { forge, view } = useForge();
  const [state, set] = useState<State>();
  const action = useRef<HTMLButtonElement>(null);
  const active = useRef(false);
  const at = pull.chain?.findIndex((row) => row.number === pull.number) ?? -1;
  const eligible =
    forge.stackMerge &&
    pull.state === "open" &&
    pull.viewer.canMerge &&
    at > 0 &&
    pull.chain?.slice(0, at).some((row) => row.state === "open" || row.state === "draft");
  if (!eligible && !state) return null;
  const running = state?.kind === "running";
  const input = state?.kind === "confirm" ? state.input : undefined;
  const base = input?.layers[0]?.base;
  const report = state?.kind === "report" ? state : undefined;
  async function preview() {
    if (active.current) return;
    active.current = true;
    set({ kind: "loading" });
    const user = await account(forge, true);
    if (!user.ok) return set({ kind: "report", error: user.failure.message });
    const destination = { repository: repo, login: user.value, number: pull.number };
    const result = await forge.previewStackMerge(destination);
    if (!result.ok) return set({ kind: "report", error: result.failure.message });
    if (result.value.layers.findLast((row) => row.action === "merge")?.number !== pull.number)
      return set({
        kind: "report",
        error: "The selected pull request changed. Refresh the stack.",
      });
    set({ kind: "confirm", input: { ...destination, ...result.value } });
  }
  async function submit(plan: Request<"mergeStack">) {
    if (!active.current) return;
    active.current = false;
    set({ kind: "running" });
    const result = await forge.mergeStack(plan);
    invalidateForgeAnswers(
      [{ project: view.project, repository: repositoryKey(plan.repository) }],
      view,
    );
    set(
      result.ok
        ? { kind: "report", steps: result.value.steps }
        : {
            kind: "report",
            error:
              result.failure.code === "uncertain"
                ? "Outcome uncertain. Refresh before trying again. " + result.failure.message
                : result.failure.message,
          },
    );
  }
  function close() {
    if (running || state?.kind === "loading") return;
    active.current = false;
    set(undefined);
    if (report) refresh();
  }
  return (
    <div>
      <Button
        ref={action}
        disabled={stale || running || state?.kind === "loading"}
        onClick={() => void preview()}
      >
        {state?.kind === "loading" ? "Checking stack…" : "Merge stack"}
      </Button>
      <Dialog
        open={!!state && state.kind !== "loading"}
        finalFocus={action}
        title={report ? "Stack merge report" : running ? "Merging stack…" : "Merge stack"}
        showClose={!running}
        onOpenChange={(open) => {
          if (!open) close();
        }}
        footer={
          input ? (
            <>
              <Button onClick={close}>Cancel</Button>
              <Button disabled={stale || !forge.stackMerge} onClick={() => void submit(input)}>
                Merge {input.layers.filter((row) => row.action === "merge").length} pull requests
              </Button>
            </>
          ) : report ? (
            <>
              <Button onClick={close}>Dismiss</Button>
              <Button onClick={refresh}>Refresh</Button>
            </>
          ) : undefined
        }
      >
        <div className="flex flex-col gap-3 wrap-anywhere">
          {running && <p role="status">Merging pull requests in order…</p>}
          {input && (
            <>
              <p>
                <Revealed
                  controls
                  text={
                    repositoryKey(input.repository) +
                    " · @" +
                    input.login +
                    " · " +
                    base +
                    " · Merge commits"
                  }
                />
              </p>
              <ol className="flex flex-col gap-3">
                {input.layers.map((layer, i) => (
                  <li key={layer.number}>
                    <strong>
                      <Revealed controls text={"#" + layer.number + " " + layer.title} />
                    </strong>
                    <p>
                      <Revealed controls text={layer.head} />
                    </p>
                    <code>{layer.headCommit}</code>
                    {i > 0 && (
                      <p>
                        <Revealed
                          controls
                          text={"Change base from " + layer.base + " to " + base}
                        />
                      </p>
                    )}
                    <p>{layer.action === "merge" ? "Merge" : "Leave open"}</p>
                  </li>
                ))}
              </ol>
              <p>Completed merges will stand if a later step fails.</p>
            </>
          )}
          {report?.error && (
            <p role="alert">
              <Revealed controls text={report.error} />
            </p>
          )}
          {report?.steps && (
            <ol>
              {report.steps.map((step) => (
                <li key={step.number + step.action}>
                  #{step.number} · {step.action === "merge" ? "Merge" : "Change base"} ·{" "}
                  {
                    {
                      done: "Completed",
                      failed: "Failed",
                      uncertain: "Outcome uncertain",
                      skipped: "Not attempted",
                    }[step.status]
                  }
                  {step.message && (
                    <p>
                      <Revealed controls text={step.message} />
                    </p>
                  )}
                </li>
              ))}
            </ol>
          )}
        </div>
      </Dialog>
    </div>
  );
}
