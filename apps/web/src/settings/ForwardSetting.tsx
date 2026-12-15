import { inSentence, useMachineName } from "../machines/name";
import { machineSave } from "./machine-save";
import { useSyncExternalStore } from "react";
import { windowsNotice } from "../browser/desktop";
import { useConnection, useSource, useSourceState } from "../sessions/data";
import { ready } from "../sessions/merged-source";
import { Switch } from "../ui/Switch";
import { SettingsRow } from "./SettingsGroup";

const edits = machineSave();

export function ForwardSetting() {
  const source = useSource();
  const connection = useConnection();
  const machine = connection.source === "server" ? connection.state.machine : "local";
  const value = useSourceState()?.settings?.allowPortForwardStreams;
  const target = machine && source.forMachine ? source.forMachine(machine) : source;
  const name = inSentence(useMachineName() ?? "this connection");
  const save = edits(target);
  const state = useSyncExternalStore(save.subscribe, save.read);
  const disabled = !machine || !ready(connection) || value === undefined || state === "saving";
  async function update(next: boolean) {
    if (disabled || save.read() === "saving" || target.getConnection() !== connection) return;
    save.set("saving");
    try {
      const outcome = await target.updateSettings({ allowPortForwardStreams: next });
      save.set(outcome.ok && target.getConnection() === connection ? "idle" : "failed");
    } catch {
      save.set("failed");
    }
  }
  return (
    <SettingsRow
      name="Allow port forwarding from Windows"
      description={
        <span className="whitespace-normal wrap-anywhere">
          {windowsNotice} Switching this off ends these streams for all clients.{" "}
          {value === undefined && "Setting unavailable."}
        </span>
      }
      failure={
        state === "failed"
          ? `Could not confirm the change. Check the setting on ${name} before trying again.`
          : null
      }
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
