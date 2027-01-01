import { gitAutoPullFeature, type GitAutoPullStatus } from "@whaleshark/protocol";
import { useState } from "react";
import { plainText } from "../git";
import { changeable, offers, useComputers } from "../projects";
import {
  type JoinedProject,
  type Project,
  SourceProvider,
  useSource,
  useSourceState,
} from "../sessions";
import { SettingsGroup, SettingsRow } from "../settings";
import { Select } from "../ui/Select";
import { useSelectAction } from "../ui/useSelectAction";

const reasons: Record<NonNullable<GitAutoPullStatus["reason"]>, string> = {
  changes: "Files have local changes",
  untracked: "A new file is not tracked by Git",
  "local-commits": "There are local commits",
  diverged: "Local and remote commits have diverged",
  "other-branch": "The default branch is not checked out with its matching upstream",
  "no-upstream": "There is no upstream branch to pull from",
  "unknown-default": "Git could not identify the remote’s default branch",
  "agent-working": "An agent is working here",
  "git-busy": "The checkout is busy",
  operation: "A Git operation is in progress",
  unavailable: "A trusted main checkout is required",
  authentication: "Git could not sign in to the remote",
  remote: "Git could not reach the remote",
  git: "Git could not complete the check",
};

function statusLine({ branch, state, behind, reason }: GitAutoPullStatus) {
  const name = branch ? plainText(branch) : "The default branch";
  if (state === "checking") return "Checking the default branch…";
  if (state === "current") return `${name} is up to date`;
  if (state === "updated") return `${name} was advanced`;
  const distance = behind ? `${behind} commit${behind === 1 ? "" : "s"} behind · ` : "";
  return distance + reasons[reason ?? "git"];
}

function AutoPullRow({ project, name }: { project: Project; name: string }) {
  const source = useSource();
  const inherited = useSourceState()?.settings?.gitAutoPull ?? false;
  const { busy, wrapper, run } = useSelectAction();
  const [failure, setFailure] = useState<string | null>(null);
  const { gitAutoPull, gitAutoPullStatus } = project;
  const status = (gitAutoPull ?? inherited) && gitAutoPullStatus;
  return (
    <SettingsRow
      name={name}
      failure={failure}
      control={(id) => (
        <div ref={wrapper} className="@container w-72 max-w-full shrink-0">
          <Select
            aria-labelledby={id}
            aria-busy={busy || undefined}
            disabled={busy}
            items={[
              { value: "inherit", label: `Use computer setting (${inherited ? "On" : "Off"})` },
              { value: "on", label: "On" },
              { value: "off", label: "Off" },
            ]}
            value={gitAutoPull === undefined ? "inherit" : gitAutoPull ? "on" : "off"}
            onValueChange={(next) => {
              setFailure(null);
              void run(async () => {
                const result = await source.setProjectChoices(project.id, {
                  gitAutoPull: next === "inherit" ? null : next === "on",
                });
                if (!result.ok) setFailure(result.failure.message);
              });
            }}
          />
        </div>
      )}
      below={
        status
          ? () => (
              <p className="text-small whitespace-normal text-muted wrap-anywhere">
                {statusLine(status)}
              </p>
            )
          : undefined
      }
    />
  );
}

export function AutoPullRows({ entry }: { entry: JoinedProject }) {
  const computers = useComputers();
  const targets = changeable(useSource(), useSourceState()?.machines, entry).filter(
    ({ source, project }) =>
      !project.withoutFolder && offers(source.getConnection(), gitAutoPullFeature),
  );
  if (!targets.length) return null;
  return (
    <SettingsGroup title="Default branch">
      {targets.map(({ source, project }) => {
        const computer = computers.find(({ id }) => id === project.machine);
        const suffix =
          entry.projects.length > 1 ? " on " + (computer?.name ?? project.machine) : "";
        return (
          <SourceProvider key={project.machine} source={source}>
            <AutoPullRow project={project} name={"Keep the default branch up to date" + suffix} />
          </SourceProvider>
        );
      })}
    </SettingsGroup>
  );
}
