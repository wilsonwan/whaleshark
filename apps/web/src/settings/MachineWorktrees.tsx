import { useFetchBeforeWorktree, setFetchBeforeWorktree } from "../worktrees/fetch-before-start";
import { useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { PathText } from "../git/PathText";
import { plainText } from "../git/paths";
import { FolderDialog } from "../projects/AddProjectDialog";
import {
  useConnection,
  useSource,
  useSourceState,
  type ConnectionStatus,
  type SessionSource,
  type SettingsChange,
} from "../sessions/data";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Switch } from "../ui/Switch";
import { connected, type CleanupTarget } from "../worktrees/cleanup";
import { CleanupDialog } from "../worktrees/CleanupDialog";
import { WorktreeInput } from "../worktrees/WorktreeInput";
import { AppCaption, MachineCaption } from "./MachineCaption";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";

export function WorktreesPage() {
  const connection = useConnection();
  const source = useSource();
  const [target, setTarget] = useState({ source, connection, key: 0 });
  if (source !== target.source || connection !== target.connection)
    setTarget({ source, connection, key: target.key + 1 });
  const [cleanup, setCleanup] = useState<CleanupTarget>();
  const opener = useRef<HTMLButtonElement>(null);
  const live = connected(connection);
  const fetchBeforeWorktree = useFetchBeforeWorktree();
  const fetchRow = (
    <SettingsRow
      name="Fetch before creating a worktree"
      description="Update the remote branch before starting a new session. Turn this off to use the last fetched commit."
      control={(id) => (
        <Switch
          aria-labelledby={id}
          checked={fetchBeforeWorktree}
          onCheckedChange={setFetchBeforeWorktree}
        />
      )}
    />
  );
  const cleanupRows = (
    <>
      <SettingsRow
        name="Worktree cleanup"
        description={
          <span className="whitespace-normal">
            Review worktrees and remove the ones you no longer need.
            {!live && " Not connected."}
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
    </>
  );
  return (
    <SettingsPageBody>
      <MachineFields key={target.key} fetchRow={fetchRow} cleanupRows={cleanupRows} />
    </SettingsPageBody>
  );
}

interface Edits {
  saving: boolean;
  days?: { text: string; rejected?: boolean };
  editing?: string;
  daysError?: string;
  sweepError?: string;
  prefixError?: string;
  folderError?: string;
}

function createEdits(connection: ConnectionStatus) {
  let state: Edits = { saving: false };
  const listeners = new Set<() => void>();
  return {
    connection,
    read: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    update(change: Partial<Edits>) {
      state = { ...state, ...change };
      for (const listener of listeners) listener();
    },
  };
}

const editsBySource = new WeakMap<SessionSource, ReturnType<typeof createEdits>>();

function editsFor(source: SessionSource, connection: ConnectionStatus) {
  const current = editsBySource.get(source);
  if (current?.connection === connection) return current;
  const edits = createEdits(connection);
  editsBySource.set(source, edits);
  return edits;
}

function MachineFields({ fetchRow, cleanupRows }: { fetchRow: ReactNode; cleanupRows: ReactNode }) {
  const source = useSource();
  const connection = useConnection();
  const { branchPrefix, worktreeFolder, worktreeIdleDays, worktreeSweep } =
    useSourceState()?.settings ?? {};
  const [choosing, setChoosing] = useState(false);
  const edits = editsFor(source, connection);
  const { saving, editing, days, daysError, sweepError, prefixError, folderError } =
    useSyncExternalStore(edits.subscribe, edits.read);
  const disabled = saving || !connected(connection);
  const range = "Enter a whole number from 1 to 365 days.";

  async function save(
    change: SettingsChange,
    error: "daysError" | "sweepError" | "prefixError" | "folderError",
    clear: Partial<Edits> = {},
  ) {
    if (edits.read().saving || !connected(connection) || source.getConnection() !== connection)
      return;
    edits.update({ saving: true, [error]: undefined });
    const result = await source.updateSettings(change);
    if (source.getConnection() !== connection) return;
    edits.update({
      saving: false,
      ...(result.ok ? clear : { [error]: plainText(result.failure.message) }),
    });
  }

  function saveDays() {
    if (worktreeIdleDays === undefined || days === undefined) return;
    const value = Number(days.text);
    if (days.rejected || !/^\d{1,3}$/.test(days.text) || value < 1 || value > 365) {
      edits.update({ daysError: range });
      return;
    }
    if (value === worktreeIdleDays) edits.update({ days: undefined, daysError: undefined });
    else void save({ worktreeIdleDays: value }, "daysError", { days: undefined });
  }

  function savePrefix() {
    if (editing === undefined || editing === branchPrefix) edits.update({ editing: undefined });
    else void save({ branchPrefix: editing }, "prefixError", { editing: undefined });
  }
  const unavailable =
    connection.source === "server" && connection.state.machine === null
      ? "Connect to a machine to change this setting."
      : "This setting is unavailable on this server.";
  return (
    <>
      <SettingsGroup title="New worktrees">
        <MachineCaption inset />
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
                    edits.update({ folderError: undefined });
                    setChoosing(true);
                  }}
                >
                  Change…
                </Button>
                <Button
                  disabled={disabled || worktreeFolder === null}
                  onClick={() => void save({ worktreeFolder: null }, "folderError")}
                >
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
                edits.update({ editing: e.currentTarget.value, prefixError: undefined });
              }}
              onBlur={savePrefix}
            />
          )}
        />
      </SettingsGroup>
      <SettingsGroup title="Fetching">
        <AppCaption />
        {fetchRow}
      </SettingsGroup>
      <SettingsGroup title="Cleanup">
        <MachineCaption inset />
        {cleanupRows}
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
                      edits.update({
                        days: { text: days?.text ?? String(worktreeIdleDays), rejected: true },
                        daysError: range,
                      });
                      return;
                    }
                    edits.update({ days: { text }, daysError: undefined });
                  }}
                  onBlur={saveDays}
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
                app closed. It removes eligible merged worktrees and their branches only when
                nothing is uncommitted or unpushed. Each removal is reported in its session.
              </span>
            )
          }
          control={(id) =>
            worktreeSweep !== undefined && (
              <Switch
                aria-labelledby={id}
                disabled={disabled}
                checked={worktreeSweep}
                onCheckedChange={(checked) => void save({ worktreeSweep: checked }, "sweepError")}
              />
            )
          }
        />
      </SettingsGroup>
    </>
  );
}
