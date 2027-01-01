import { settingOfParts, type FollowedSetting, type SettingsScope } from "@whaleshark/protocol";
import { useState, useSyncExternalStore } from "react";
import { plainText } from "../git";
import {
  ready,
  useConnection,
  useSource,
  useSourceState,
  type MachineSettings,
  type Outcome,
  type SettingsChange,
} from "../sessions";
import { Button } from "../ui/Button";
import type { Met } from "./first-meeting";
import { ownSync } from "./sync";

const { meetings } = ownSync;

const labels: Record<FollowedSetting, string> = {
  newSessionAgent: "agent for new sessions",
  branchPrefix: "fixed word of branch names",
  branchNaming: "branch names",
  branchInstructions: "rules for branch names",
  titleInstructions: "instructions for session titles",
  gitTextStyle: "style of commits and pull requests",
  gitTextRules: "rules for commits and pull requests",
  pullRequestTemplate: "using a pull request template",
  dropAgentCredit: "leaving out agent credit",
  promptSuggestions: "prompt suggestions",
  continueAfterLimit: "continuing after a limit",
  snoozeUntilLimit: "snoozing until a limit resets",
  worktreeSweep: "removing merged worktrees",
  updateByItself: "updating by itself",
  worktreeIdleDays: "days until a worktree is proposed",
  priceOverrides: "prices",
  modelAliases: "model names",
  onlyModels: "models shown",
  agentPreferences: "models shown",
  agentDetails: "names and colours of agents",
};

/** Says once that a computer met now had other settings than the person's other computers. */
export function MetNotice() {
  const met = useSyncExternalStore(meetings.subscribe, meetings.met, meetings.met);
  const source = useSource();
  const state = useSourceState();
  const connection = useConnection();
  const own = connection.source === "server" ? connection.state.machine : null;
  const machines = source.forMachine
    ? (state?.machines ?? [])
    : own === null
      ? []
      : [{ id: own, name: "This computer", connection, settings: state?.settings ?? null }];
  for (const one of met) {
    const machine = machines.find(({ id }) => id === one.computer);
    if (!machine) continue;
    return (
      <Notice
        key={one.computer}
        met={one}
        name={machine.name}
        settings={ready(machine.connection) ? machine.settings : null}
        update={(change) => (source.forMachine?.(one.computer) ?? source).updateSettings(change)}
      />
    );
  }
  return null;
}

function Notice({
  met: { computer, had },
  name,
  settings,
  update,
}: {
  met: Met;
  name: string;
  /** Null while the computer is not connected. */
  settings: MachineSettings | null;
  update: (change: SettingsChange) => Promise<Outcome<void>>;
}) {
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const what = [...new Set(had.map(({ setting }) => labels[setting]))].join(", ");
  async function undo() {
    if (!settings) return;
    const values = had.map(({ setting, parts }) => [
      setting,
      settingOfParts(setting, parts, settings[setting]),
    ]);
    const scope: SettingsScope = "here";
    setSaving(true);
    const outcome = await update({ ...Object.fromEntries(values), scope } as SettingsChange);
    setSaving(false);
    if (outcome.ok) meetings.undo(computer);
    else setFailure(plainText(outcome.failure.message));
  }
  return (
    <section
      aria-label={`Settings on ${name}`}
      className="mx-2 mb-2 flex flex-col gap-2 rounded-card bg-fill p-3 text-small wrap-anywhere"
    >
      <p role="status">
        <span className="font-medium text-primary">
          {name} and your other computers now use the same settings.
        </span>{" "}
        They differed in: {what}. Undo lets {name} keep its own.
        {!settings && ` Connect to ${name} to undo.`}
      </p>
      {failure && (
        <p role="alert" className="text-error">
          {failure}
        </p>
      )}
      <div className="flex flex-wrap gap-1.5">
        <Button disabled={saving} onClick={() => meetings.forget(computer)}>
          Got it
        </Button>
        <Button disabled={saving || !settings} onClick={() => void undo()}>
          Undo
        </Button>
      </div>
    </section>
  );
}
