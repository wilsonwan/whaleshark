import { useSyncExternalStore } from "react";
import { windowsNotice } from "../browser/desktop";
import { useConnection, useSource, useSourceState, type SessionSource } from "../sessions/data";
import { ready } from "../sessions/merged-source";
import { Revealed } from "../ui/Revealed";
import { Switch } from "../ui/Switch";
import { useCleanupMachine } from "../worktrees/cleanup";
import { SettingsRow } from "./SettingsGroup";

function saveState() {
  let state: "idle" | "saving" | "failed" = "idle";
  const listeners = new Set<() => void>();
  return {
    read: () => state,
    subscribe(this: void, listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next: typeof state) {
      state = next;
      for (const listener of listeners) listener();
    },
  };
}
const saves = new WeakMap<SessionSource, ReturnType<typeof saveState>>();
function edits(source: SessionSource) {
  let save = saves.get(source);
  if (!save) {
    save = saveState();
    saves.set(source, save);
  }
  return save;
}

export function ForwardSetting() {
  const source = useSource();
  const connection = useConnection();
  const name = useCleanupMachine(connection);
  const machine = connection.source === "server" ? connection.state.machine : "local";
  const value = useSourceState()?.settings?.allowPortForwardStreams;
  const target = machine && source.forMachine ? source.forMachine(machine) : source;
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
          On <Revealed text={name} />. {windowsNotice} Switching this off ends these streams for all
          clients. {value === undefined && "Setting unavailable."}
        </span>
      }
      failure={
        state === "failed"
          ? "Could not confirm the change. Check this machine’s setting before trying again."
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
