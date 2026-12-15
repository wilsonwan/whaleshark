import { inSentence, useMachineName } from "../machines/name";
import { useState, useSyncExternalStore } from "react";
import { plainText } from "../git/paths";
import { useConnection, useSource, useSourceState } from "../sessions/data";
import { ready } from "../sessions/merged-source";
import { Switch } from "../ui/Switch";
import { machineSave } from "./machine-save";
import { MachineCaption } from "./MachineCaption";
import { DefaultPermissionMode, MachineSettingsUnavailable } from "./MachineSetting";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";

const limitSettings = {
  continueAfterLimit: { name: "Continue after the limit resets", edits: machineSave() },
  snoozeUntilLimit: { name: "Snooze until the limit resets", edits: machineSave() },
};
type LimitSetting = keyof typeof limitSettings;

function LimitSwitch({ setting }: { setting: LimitSetting }) {
  const source = useSource();
  const connection = useConnection();
  const machine = connection.source === "server" ? connection.state.machine : "local";
  const value = useSourceState()?.settings?.[setting];
  const target = machine && source.forMachine ? source.forMachine(machine) : source;
  const { name, edits } = limitSettings[setting];
  const where = inSentence(useMachineName() ?? "this connection");
  const save = edits(target);
  const state = useSyncExternalStore(save.subscribe, save.read);
  const [failure, setFailure] = useState<string | null>(null);
  const disabled = !machine || !ready(connection) || value === undefined || state === "saving";
  async function update(next: boolean) {
    if (disabled || save.read() === "saving" || target.getConnection() !== connection) return;
    save.set("saving");
    setFailure(null);
    const unconfirmed = `Could not confirm the change. Check the setting on ${where} before trying again.`;
    try {
      const outcome = await target.updateSettings(
        setting === "continueAfterLimit"
          ? { continueAfterLimit: next }
          : { snoozeUntilLimit: next },
      );
      if (!outcome.ok) setFailure(plainText(outcome.failure.message));
      else if (target.getConnection() !== connection) setFailure(unconfirmed);
    } catch {
      setFailure(unconfirmed);
    }
    save.set("idle");
  }
  return (
    <SettingsRow
      name={name}
      description={value === undefined ? `This setting is unavailable on ${where}.` : undefined}
      failure={failure}
      control={(id) => (
        <Switch
          aria-labelledby={id}
          checked={value === true}
          disabled={disabled}
          aria-busy={state === "saving"}
          onCheckedChange={(next) => void update(next)}
        />
      )}
    />
  );
}

export function SessionsPage() {
  return (
    <SettingsPageBody>
      <MachineCaption />
      <SettingsGroup title="New sessions">
        <DefaultPermissionMode />
        <MachineSettingsUnavailable />
      </SettingsGroup>
      <SettingsGroup title="When a limit stops a turn">
        <p className="px-3.5 py-1.5 text-small text-muted">
          Snooze lasts until a known reset. Continuation schedules a fixed message one minute after
          the reset, up to three consecutive automatic turns to avoid an endless loop. Sending a
          message or switching continuation off cancels pending continuation. Both settings can be
          on together.
        </p>
        <LimitSwitch setting="continueAfterLimit" />
        <LimitSwitch setting="snoozeUntilLimit" />
      </SettingsGroup>
    </SettingsPageBody>
  );
}
