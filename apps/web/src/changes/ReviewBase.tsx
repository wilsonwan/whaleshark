import type { GitComparison } from "@whaleshark/protocol";
import { useEffect, useState } from "react";
import { BranchSearch } from "../git/BranchSearch";
import { plainText } from "../git/paths";
import { useGitSource, type BranchChoice } from "../git/source";
import { Button } from "../ui/Button";

function label(choice: GitComparison) {
  return choice === "auto"
    ? "Automatic"
    : choice.remote
      ? choice.remote + "/" + choice.name
      : choice.name;
}

export function ReviewBase({
  session,
  choice,
  resolved,
  choose,
}: {
  session: string;
  choice: GitComparison;
  resolved?: string;
  choose: (choice: GitComparison) => void;
}) {
  const source = useGitSource();
  const [open, setOpen] = useState(false);
  const [attempt, retry] = useState(0);
  const [branches, setBranches] = useState<BranchChoice[]>();
  const [failure, setFailure] = useState<string>();
  useEffect(() => {
    if (!open) return;
    let live = true;
    setBranches(undefined);
    setFailure(undefined);
    void source.branches(session, true).then((result) => {
      if (!live) return;
      if (result.ok) setBranches(result.value.branches);
      else setFailure(result.failure.message);
    });
    return () => {
      live = false;
    };
  }, [session, source, open, attempt]);
  const options: GitComparison[] = [
    "auto",
    ...(branches ?? []).map(({ name, remote }) => ({ name, remote })),
  ];
  const selected = options.findIndex((option) =>
    option === "auto"
      ? choice === "auto"
      : choice !== "auto" && choice.name === option.name && choice.remote === option.remote,
  );
  return (
    <div className="max-w-full min-w-0 flex-[1_1_10rem]">
      <BranchSearch
        current={null}
        selected={String(selected)}
        items={options.map((option, index) => ({
          value: String(index),
          label: label(option),
          accessibleName: plainText(label(option)),
          group:
            option === "auto" ? undefined : option.remote ? "Remote branches" : "Local branches",
          note: option === "auto" ? undefined : option.remote ? "Remote" : "Local",
        }))}
        review={{
          label: choice === "auto" && resolved ? "Automatic · " + resolved : label(choice),
          toggle: setOpen,
        }}
        choose={(key) => choose(options[Number(key)]!)}
        notice={
          failure ? (
            <div role="alert" className="p-2">
              {failure} <Button onClick={() => retry((n) => n + 1)}>Try again</Button>
            </div>
          ) : !branches ? (
            <p className="p-2 text-muted">Loading branches…</p>
          ) : null
        }
      />
    </div>
  );
}
