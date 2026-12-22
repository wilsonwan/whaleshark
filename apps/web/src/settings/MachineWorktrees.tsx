import { useRef, useState } from "react";
import { PathText } from "../git/PathText";
import { FolderDialog } from "../projects/AddProjectDialog";
import { useConnection, useSource } from "../sessions/data";
import { machineSettingsError } from "../sessions/worktree-actions";
import { Button } from "../ui/Button";
import { cx, disabledLook } from "../ui/classes";
import { Switch } from "../ui/Switch";
import { connected, type CleanupTarget } from "../worktrees/cleanup";
import { CleanupDialog } from "../worktrees/CleanupDialog";
import { WorktreeInput } from "../worktrees/WorktreeInput";
import {
  branchInstructions,
  branchNaming,
  branchNamingItems,
  branchPrefix,
  worktreeFolder,
  worktreeIdleDays,
  worktreeSweep,
} from "./machine-settings";
import { appScope, MachineCaption } from "./MachineCaption";
import { useScope } from "./scope";
import { useDraft, useSetting } from "./setting";
import { NumberSetting, SelectSetting, SettingRow, SwitchSetting } from "./SettingRows";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";
import { useSavedSetting } from "../saved-settings/store";

const parsePrefix = (text: string) => {
  const error = machineSettingsError({ branchPrefix: text });
  return error ? { error } : { value: text };
};

function BranchPrefix() {
  const state = useSetting(branchPrefix);
  const draft = useDraft<string>(branchPrefix, state, { keepRefused: true, parse: parsePrefix });
  return (
    <SettingRow
      name="Branch name prefix"
      description="Leave empty for no prefix."
      state={state}
      error={draft.error}
      control={(id) => (
        <WorktreeInput
          aria-labelledby={id}
          disabled={state.disabled && !state.saving}
          readOnly={state.saving}
          placeholder={state.mixed ? "Mixed" : undefined}
          value={draft.text}
          onChange={(event) => draft.type(event.currentTarget.value)}
          onBlur={() => void draft.commit()}
        />
      )}
    />
  );
}

const parseInstructions = (text: string) => {
  const error = machineSettingsError({ branchInstructions: text });
  return error ? { error } : { value: text };
};

function BranchInstructions() {
  const state = useSetting(branchInstructions);
  const draft = useDraft<string>(branchInstructions, state, {
    keepRefused: true,
    parse: parseInstructions,
  });
  return (
    <SettingRow
      name="Branch name instructions"
      description="A model follows these for the whole name. Leave empty for a short description without a prefix."
      state={{ ...state, lines: state.mixed ? state.lines : [] }}
      error={draft.error}
      below={(id) => (
        <textarea
          aria-labelledby={id}
          rows={3}
          className={cx(
            "block w-full resize-y rounded-md border border-line bg-elevated px-2 py-1.5 text-small text-primary transition-colors",
            "placeholder:text-subtle focus:border-line-strong",
            disabledLook,
          )}
          disabled={state.disabled && !state.saving}
          readOnly={state.saving}
          placeholder={
            state.mixed
              ? "Mixed"
              : "For example: Start with the issue number, then a short description."
          }
          value={draft.text}
          onChange={(event) => draft.type(event.currentTarget.value)}
          onBlur={() => void draft.commit()}
        />
      )}
    />
  );
}

const namingText = {
  prefix: "Your prefix, then a short description, such as ws/add-search.",
  semantic:
    "A prefix for the kind of work, then a short description, such as feat/add-search or fix/login-timeout.",
  custom: "Your own instructions for the whole name.",
};

function BranchNames() {
  const { known, value } = useSetting(branchNaming);
  if (!known) return <BranchPrefix />;
  return (
    <>
      <SelectSetting
        setting={branchNaming}
        items={branchNamingItems}
        name="Branch names"
        description={value ? namingText[value] : "How automatic branch names are made."}
      />
      {value === "prefix" && <BranchPrefix />}
      {value === "custom" && <BranchInstructions />}
    </>
  );
}

const oneOnly = "Choose one connection to change this.";

function WorktreeFolder() {
  const { all } = useScope();
  const state = useSetting(worktreeFolder, true);
  const [choosing, setChoosing] = useState(false);
  const disabled = all || state.disabled;
  return (
    <>
      <SettingRow
        name="Worktree folder"
        description={all ? oneOnly : "Existing worktrees stay where they are."}
        state={state}
        control={(id) =>
          state.known && (
            <div className="flex gap-2">
              <Button
                aria-describedby={id}
                disabled={disabled}
                onClick={() => {
                  state.forget();
                  setChoosing(true);
                }}
              >
                Change…
              </Button>
              <Button
                disabled={disabled || state.value === null}
                onClick={() => void state.write(null)}
              >
                Use default
              </Button>
            </div>
          )
        }
      />
      {state.known && !all && (
        <p className="px-3.5 py-2 font-code text-code wrap-anywhere">
          <PathText text={state.value ?? "worktrees in the data folder"} />
        </p>
      )}
      {choosing && !all && <FolderDialog open worktree onClose={() => setChoosing(false)} />}
    </>
  );
}

function Cleanup() {
  const { all } = useScope();
  const connection = useConnection();
  const source = useSource();
  const [cleanup, setCleanup] = useState<CleanupTarget>();
  const opener = useRef<HTMLButtonElement>(null);
  const live = connected(connection);
  return (
    <>
      <SettingsRow
        name="Worktree cleanup"
        description={
          <span className="whitespace-normal">
            Review worktrees and remove the ones you no longer need.
            {all ? ` ${oneOnly}` : !live && " Not connected."}
          </span>
        }
        control={() => (
          <Button
            ref={opener}
            disabled={all || !live}
            onClick={() => {
              if (source.getConnection() === connection) setCleanup({ source, connection });
            }}
          >
            Clean up worktrees…
          </Button>
        )}
      />
      {cleanup?.source === source && cleanup.connection === connection && !all && (
        <CleanupDialog
          target={cleanup}
          close={() => setCleanup(undefined)}
          focus={() => opener.current ?? true}
        />
      )}
    </>
  );
}

export function WorktreesPage() {
  const [fetchBeforeWorktree, setFetchBeforeWorktree] = useSavedSetting("newSession.fetchFirst");
  return (
    <SettingsPageBody>
      <MachineCaption />
      <SettingsGroup title="New worktrees">
        <WorktreeFolder />
        <BranchNames />
      </SettingsGroup>
      <SettingsGroup title="Fetching" caption={appScope}>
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
      </SettingsGroup>
      <SettingsGroup title="Cleanup">
        <Cleanup />
        <NumberSetting
          setting={worktreeIdleDays}
          name="Propose worktrees not used for"
          description="Inactivity alone never causes automatic removal."
          max={365}
          unit="days"
          keepRefused
        />
        <SwitchSetting
          setting={worktreeSweep}
          name="Remove merged worktrees automatically"
          description="The server can start a minute after you enable this, then checks daily even with the app closed. It removes eligible merged worktrees and their branches only when nothing is uncommitted or unpushed. Each removal is reported in its session."
        />
      </SettingsGroup>
    </SettingsPageBody>
  );
}
