import { useState } from "react";
import { trustWhyText } from "@whaleshark/protocol";
import { PathText } from "../git";
import { ready, useConnection, useSource, useSourceState } from "../sessions";
import { Button } from "../ui/Button";

/** Asks whether agents may use what the project's folder brings along. */
export function TrustStep({
  project,
  onDecided,
  disabled = false,
}: {
  project: string;
  onDecided: () => void;
  disabled?: boolean;
}) {
  const source = useSource();
  const live = ready(useConnection()) && !disabled;
  const path = useSourceState()?.projects.find(({ id }) => id === project)?.path;
  const [isSaving, setIsSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function decide(trusted: boolean) {
    setIsSaving(true);
    setProblem(null);
    const outcome = await source.setProjectTrust(project, trusted ? "trusted" : "untrusted");
    setIsSaving(false);
    if (outcome.ok) onDecided();
    else setProblem(outcome.failure.message);
  }

  return (
    <div className="flex flex-col gap-3">
      {path !== undefined && (
        <p className="font-code text-code whitespace-pre-wrap">
          <PathText text={path} />
        </p>
      )}
      <p>
        It holds settings or instructions for agents. {trustWhyText} It also lets the folder tell
        agents what to do.
      </p>
      <p role="alert" className="text-small text-error empty:hidden">
        {problem}
      </p>
      <div className="flex justify-end gap-2">
        <Button disabled={!live || isSaving} onClick={() => void decide(false)}>
          Don't trust
        </Button>
        <Button variant="primary" disabled={!live || isSaving} onClick={() => void decide(true)}>
          Trust
        </Button>
      </div>
    </div>
  );
}
