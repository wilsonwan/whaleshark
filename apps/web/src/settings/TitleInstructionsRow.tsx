import { sessionTitleInstructionsFeature } from "@whaleshark/protocol";
import { useState } from "react";
import type { changeable } from "../projects";
import { connectionId, hasFeature, useMachineRows, useSource } from "../sessions";
import { useSelectAction } from "../ui/useSelectAction";
import { SettingsGroup, SettingsRow } from "./SettingsGroup";
import { parseTitleInstructions, TitleInstructionsField } from "./TitleInstructions";

type Targets = ReturnType<typeof changeable>;

export function titleTargets(targets: Targets) {
  return targets.filter(({ source }) =>
    hasFeature(source.getConnection(), sessionTitleInstructionsFeature),
  );
}

export function TitleInstructionsRow({ targets }: { targets: Targets }) {
  const available = titleTargets(targets);
  if (!available.length) return null;
  const scope = available.map(({ project, source }) => [
    project.machine,
    project.id,
    connectionId(source.getConnection()),
  ]);
  return <Editor key={JSON.stringify(scope)} targets={available} />;
}

function Editor({ targets }: { targets: Targets }) {
  const { forMachine } = useSource();
  const computers = useMachineRows();
  const name = (machine: string) =>
    forMachine && computers.length > 1
      ? computers.find(({ id }) => id === machine)?.name
      : undefined;
  const { run, busy } = useSelectAction();
  const values = targets.map(({ project }) => project.titleInstructions ?? "");
  const mixed = values.some((value) => value !== values[0]);
  const saved = mixed ? "" : values[0]!;
  const [draft, setDraft] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  async function commit() {
    if (draft === null || busy) return;
    const parsed = parseTitleInstructions(draft);
    if ("error" in parsed) return setFailure(parsed.error);
    if (!mixed && parsed.value === saved) return setDraft(null);
    const refusals = await run(() =>
      Promise.all(
        targets.map(async ({ source, project }) => {
          const result = await source.setProjectChoices(project.id, {
            titleInstructions: parsed.value,
          });
          if (result.ok) return [];
          const computer = name(project.machine);
          return [
            computer
              ? `${computer} did not change: ${result.failure.message}`
              : result.failure.message,
          ];
        }),
      ),
    );
    const error = refusals.flat().join("\n");
    setFailure(error || null);
    if (!error) setDraft(null);
  }

  return (
    <SettingsGroup title="Session titles">
      <SettingsRow
        name="Title instructions"
        description="These replace the computer’s instructions for new sessions and when you ask for a new title. Leave blank to follow the computer."
        lines={
          mixed
            ? targets.map(
                ({ project }, i) =>
                  `${name(project.machine) ?? project.machine}: ${values[i] || "Follow the computer"}`,
              )
            : undefined
        }
        failure={failure}
        control={() =>
          busy && (
            <span role="status" className="text-small text-muted">
              Saving…
            </span>
          )
        }
        below={(id) => (
          <TitleInstructionsField
            id={id}
            value={draft ?? saved}
            mixed={mixed && draft === null}
            saving={busy}
            invalid={!!failure}
            type={(text) => {
              setFailure(null);
              setDraft(text);
            }}
            commit={commit}
          />
        )}
      />
    </SettingsGroup>
  );
}
