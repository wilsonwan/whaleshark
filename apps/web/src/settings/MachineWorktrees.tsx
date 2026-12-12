import { useRef, useState } from "react";
import { PathText } from "../git/PathText";
import { plainText } from "../git/paths";
import { FolderDialog } from "../projects/AddProjectDialog";
import { useConnection, useSource, useSourceState } from "../sessions/data";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Switch } from "../ui/Switch";
import { connected, useCleanupMachine, type CleanupTarget } from "../worktrees/cleanup";
import { CleanupDialog } from "../worktrees/CleanupDialog";
import { WorktreeInput } from "../worktrees/WorktreeInput";
import { SettingsGroup, SettingsRow } from "./SettingsGroup";

export function MachineWorktrees() {
  const connection = useConnection();
  const source = useSource();
  const [target, setTarget] = useState({ source, connection, key: 0 });
  if (source !== target.source || connection !== target.connection)
    setTarget({ source, connection, key: target.key + 1 });
  const [cleanup, setCleanup] = useState<CleanupTarget>();
  const opener = useRef<HTMLButtonElement>(null);
  const machine = useCleanupMachine(connection);
  const live = connected(connection);
  return (
    <SettingsGroup title="Worktrees">
      <SettingsRow
        name="Worktree cleanup"
        description={
          <span className="whitespace-normal wrap-anywhere">
            <PathText text={machine} />
            {!live && " · Not connected"}
          </span>
        }
        control={() => (
          <Button
            ref={opener}
            disabled={!live}
            onClick={() => {
              if (source.getConnection() === connection) setCleanup({ source, connection });
            }}
          >
            Clean up worktrees…
          </Button>
        )}
      />
      {cleanup && (
        <CleanupDialog
          target={cleanup}
          close={() => setCleanup(undefined)}
          focus={() => opener.current ?? true}
        />
      )}
      <MachineFields key={target.key} />
    </SettingsGroup>
  );
}

function MachineFields() {
  const source = useSource();
  const connection = useConnection();
  const { branchPrefix, worktreeFolder, worktreeIdleDays, worktreeSweep } =
    useSourceState()?.settings ?? {};
  const [editing, setEditing] = useState<string>();
  const [choosing, setChoosing] = useState(false);
  const [prefixError, setPrefixError] = useState<string>();
  const [folderError, setFolderError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [days, setDays] = useState<{ text: string; rejected?: boolean }>();
  const [daysError, setDaysError] = useState<string>();
  const [sweepError, setSweepError] = useState<string>();
  const disabled = saving || !connected(connection);
  const writable = () => !disabled && source.getConnection() === connection;
  const range = "Enter a whole number from 1 to 365 days.";
  async function saveDays() {
    if (!writable() || worktreeIdleDays === undefined || days === undefined) return;
    const value = Number(days.text);
    if (days.rejected || !/^\d{1,3}$/.test(days.text) || value < 1 || value > 365) {
      setDaysError(range);
      return;
    }
    if (value === worktreeIdleDays) {
      setDays(undefined);
      return;
    }
    setSaving(true);
    const result = await source.updateSettings({ worktreeIdleDays: value });
    setSaving(false);
    if (result.ok) {
      setDays(undefined);
      setDaysError(undefined);
    } else setDaysError(plainText(result.failure.message));
  }
  async function saveSweep(checked: boolean) {
    if (!writable() || worktreeSweep === undefined) return;
    setSaving(true);
    setSweepError(undefined);
    const result = await source.updateSettings({ worktreeSweep: checked });
    setSaving(false);
    if (!result.ok) setSweepError(plainText(result.failure.message));
  }
  async function save() {
    if (!writable()) return;
    if (editing === undefined || editing === branchPrefix) {
      setEditing(undefined);
      return;
    }
    setSaving(true);
    const result = await source.updateSettings({ branchPrefix: editing });
    setSaving(false);
    if (result.ok) setEditing(undefined);
    else setPrefixError(plainText(result.failure.message));
  }
  async function reset() {
    if (!writable()) return;
    setFolderError(undefined);
    setSaving(true);
    const result = await source.updateSettings({ worktreeFolder: null });
    setSaving(false);
    if (!result.ok) setFolderError(plainText(result.failure.message));
  }
  const unavailable = "This setting is unavailable on this server.";
  return (
    <>
      <SettingsRow
        name="Propose worktrees not used for"
        description={
          worktreeIdleDays === undefined ? (
            unavailable
          ) : (
            <span className="whitespace-normal">
              Inactivity alone never causes automatic removal.
            </span>
          )
        }
        failure={daysError}
        control={(id) =>
          worktreeIdleDays !== undefined && (
            <div className="flex items-center gap-2">
              <Input
                className="w-16"
                inputMode="numeric"
                aria-labelledby={id}
                disabled={disabled}
                aria-invalid={!!daysError}
                value={days?.text ?? String(worktreeIdleDays)}
                onChange={(event) => {
                  const text = event.currentTarget.value;
                  if (text.length > 3 || plainText(text) !== text) {
                    setDays({ text: days?.text ?? String(worktreeIdleDays), rejected: true });
                    setDaysError(range);
                    return;
                  }
                  setDays({ text });
                  setDaysError(undefined);
                }}
                onBlur={() => void saveDays()}
              />
              days
            </div>
          )
        }
      />
      <SettingsRow
        name="Remove merged worktrees automatically"
        failure={sweepError}
        description={
          worktreeSweep === undefined ? (
            unavailable
          ) : (
            <span className="whitespace-normal">
              The server can start a minute after you enable this, then checks daily even with the
              app closed. It removes eligible merged worktrees and their branches only when nothing
              is uncommitted or unpushed. Each removal is reported in its session.
            </span>
          )
        }
        control={(id) =>
          worktreeSweep !== undefined && (
            <Switch
              aria-labelledby={id}
              disabled={disabled}
              checked={worktreeSweep}
              onCheckedChange={(checked) => void saveSweep(checked)}
            />
          )
        }
      />
      <SettingsRow
        name="Worktree folder"
        failure={folderError}
        description={
          worktreeFolder === undefined ? unavailable : "Existing worktrees stay where they are."
        }
        control={(id) =>
          worktreeFolder !== undefined && (
            <div className="flex gap-2">
              <Button
                aria-describedby={id}
                disabled={disabled}
                onClick={() => {
                  setFolderError(undefined);
                  setChoosing(true);
                }}
              >
                Change…
              </Button>
              <Button disabled={disabled || worktreeFolder === null} onClick={() => void reset()}>
                Use default
              </Button>
            </div>
          )
        }
      />
      {worktreeFolder !== undefined && (
        <p className="px-3.5 py-2 font-code text-code wrap-anywhere">
          <PathText text={worktreeFolder ?? "worktrees in the data folder"} />
        </p>
      )}
      {choosing && <FolderDialog open worktree onClose={() => setChoosing(false)} />}
      <SettingsRow
        name="Branch name prefix"
        failure={prefixError}
        description={
          branchPrefix === undefined
            ? unavailable
            : "Applies only to automatic branch names. Leave empty for no prefix."
        }
        control={(id) => (
          <WorktreeInput
            aria-labelledby={id}
            disabled={branchPrefix === undefined || !connected(connection)}
            readOnly={saving}
            value={editing ?? branchPrefix ?? ""}
            onChange={(e) => {
              setEditing(e.currentTarget.value);
              setPrefixError(undefined);
            }}
            onBlur={() => void save()}
          />
        )}
      />
    </>
  );
}
