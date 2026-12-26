import { ModeIcon, modeName, modeSentences, permissionModes, startingMode } from "../permissions";
import type { Agent } from "../sessions";
import { ChoiceCard, ChoiceCards } from "../ui/ChoiceCard";
import type { useChoice } from "./choice";

export function PermissionStep({
  agent,
  titleId,
  choice,
}: {
  agent: Agent;
  titleId: string;
  choice: ReturnType<typeof useChoice<string>>;
}) {
  const { value, locked, problem, choose } = choice;
  const offered = permissionModes.filter((mode) =>
    agent.modes?.some((entry) => entry.mode === mode),
  );
  if (offered.length === 0)
    return <p className="text-muted">{agent.name} has no choice of permissions.</p>;
  return (
    <>
      <ChoiceCards
        aria-labelledby={titleId}
        value={value === undefined ? null : startingMode(offered, value)}
        onValueChange={choose}
        disabled={locked}
        className="flex flex-col gap-2.5"
      >
        {offered.map((mode) => (
          <ChoiceCard
            key={mode}
            value={mode}
            name={modeName(mode)}
            detail={modeSentences[mode]}
            icon={<ModeIcon mode={mode} aria-hidden className="size-5 shrink-0 text-muted" />}
          />
        ))}
      </ChoiceCards>
      {problem && (
        <p role="alert" className="text-small text-error whitespace-pre-line wrap-anywhere">
          {problem}
        </p>
      )}
    </>
  );
}
