import { useState } from "react";
import { PathText } from "../git/PathText";
import { plainText } from "../git/paths";
import { FolderDialog } from "../projects/AddProjectDialog";
import { useConnection, useSource, useSourceState } from "../sessions/data";
import { Button } from "../ui/Button";
import { WorktreeInput } from "../worktrees/WorktreeInput";
import { SettingsGroup, SettingsRow } from "./SettingsGroup";

export function MachineWorktrees() {
  const connection = useConnection();
  const source = useSource();
  const [target, setTarget] = useState({ source, connection, key: 0 });
  if (source !== target.source || connection !== target.connection)
    setTarget({ source, connection, key: target.key + 1 });
  return <MachineFields key={target.key} />;
}

function MachineFields() {
  const source = useSource();
  const { branchPrefix, worktreeFolder } = useSourceState()?.settings ?? {};
  const [editing, setEditing] = useState<string>();
  const [choosing, setChoosing] = useState(false);
  const [prefixError, setPrefixError] = useState<string>();
  const [folderError, setFolderError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  async function save() {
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
    setFolderError(undefined);
    setResetting(true);
    const result = await source.updateSettings({ worktreeFolder: null });
    setResetting(false);
    if (!result.ok) setFolderError(plainText(result.failure.message));
  }
  const unavailable = "This setting is unavailable on this server.";
  return (
    <SettingsGroup title="Worktrees">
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
                disabled={resetting}
                onClick={() => {
                  setFolderError(undefined);
                  setChoosing(true);
                }}
              >
                Change…
              </Button>
              <Button disabled={resetting || worktreeFolder === null} onClick={() => void reset()}>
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
            disabled={branchPrefix === undefined}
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
    </SettingsGroup>
  );
}
