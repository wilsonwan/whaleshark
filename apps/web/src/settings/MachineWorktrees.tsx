import { defaultBranchPrefix } from "@whaleshark/protocol";
import { useRef, useState } from "react";
import { PathText, plainText } from "../git";
import { FolderDialog } from "../projects";
import { useConnection, useSource } from "../sessions";
import { machineSettingsError } from "../sessions/worktree-actions";
import { Button } from "../ui/Button";
import { cx, disabledLook, fieldLook } from "../ui/classes";
import { Select } from "../ui/SearchSelect";
import { Switch } from "../ui/Switch";
import { useSelectAction } from "../ui/useSelectAction";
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
  prepareWorktrees,
} from "./machine-settings";
import { useScope } from "./scope";
import { useDraft, useSetting } from "./setting";
import { NumberSetting, SettingRow, SwitchSetting } from "./SettingRows";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";
import { useSavedSetting } from "../saved-settings/store";

const parsePrefix = (text: string) => {
  const error = machineSettingsError({ branchPrefix: text });
  return error ? { error } : { value: text };
};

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
      name="Your rules"
      description="For the whole name. Leave empty for a short description."
      state={{ ...state, lines: state.mixed || state.apart.length > 0 ? state.lines : [] }}
      error={draft.error}
      below={(id) => (
        <textarea
          aria-labelledby={id}
          rows={3}
          className={cx(fieldLook, "block w-full resize-y px-3 py-2 text-small", disabledLook)}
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

const newNames = {
  semantic: "The kind of work and a short description, like feat/add-search",
  custom: "The whole name follows your rules",
};

function BranchNames() {
  const naming = useSetting(branchNaming);
  const prefix = useSetting(branchPrefix);
  const draft = useDraft<string>(branchPrefix, prefix, { keepRefused: true, parse: parsePrefix });
  const { wrapper, run } = useSelectAction();
  const kind = naming.known ? naming.value : "prefix";
  const typed = kind === "prefix";
  const states = [...(naming.known ? [naming] : []), ...(typed ? [prefix] : [])];
  const failures = states.flatMap((state) => state.failure ?? []);
  return (
    <>
      <SettingRow
        name="Branch names"
        description={
          !kind
            ? "How new branches are named"
            : kind !== "prefix"
              ? newNames[kind]
              : prefix.value === ""
                ? "A short description, like add-search"
                : `A fixed word and a short description, like ${plainText(prefix.value ?? defaultBranchPrefix)}add-search`
        }
        state={{
          ...(naming.known ? naming : prefix),
          lines: [...new Set(states.flatMap((state) => state.lines))],
          failure: failures.length ? failures.join("\n") : null,
          saving: states.some((state) => state.saving),
          onlyHere: states.some((state) => state.onlyHere),
          follow: async () => {
            for (const state of states) if (state.onlyHere) await state.follow();
          },
        }}
        error={typed ? draft.error : null}
        control={(id) => (
          <>
            {naming.known && (
              <div ref={wrapper}>
                <Select
                  aria-labelledby={id}
                  aria-busy={naming.saving || undefined}
                  className="w-auto"
                  items={branchNamingItems}
                  value={naming.value ?? null}
                  placeholder="Mixed"
                  disabled={naming.disabled}
                  onValueChange={(next) => void run(() => naming.write(next))}
                />
              </div>
            )}
            {typed && (
              <div className="w-32">
                <WorktreeInput
                  aria-label="Fixed word"
                  disabled={prefix.disabled && !prefix.saving}
                  readOnly={prefix.saving}
                  placeholder={prefix.mixed ? "Mixed" : "None"}
                  value={draft.text}
                  onChange={(event) => draft.type(event.currentTarget.value)}
                  onBlur={() => void draft.commit()}
                />
              </div>
            )}
          </>
        )}
      />
      {kind === "custom" && <BranchInstructions />}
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
        name="Folder"
        description={
          all ? (
            oneOnly
          ) : state.known ? (
            <span className="wrap-anywhere">
              <PathText text={state.value ?? "worktrees in the data folder"} />
            </span>
          ) : undefined
        }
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
              {state.value !== null && (
                <Button disabled={disabled} onClick={() => void state.write(null)}>
                  Use default
                </Button>
              )}
            </div>
          )
        }
      />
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
        name="Clean up now"
        description={
          <span className="whitespace-normal">
            {all ? oneOnly : live ? "Choose which unused worktrees to remove" : "Not connected"}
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
            Look at them…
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
  const available = useSetting(prepareWorktrees).known;
  const [fetchBeforeWorktree, setFetchBeforeWorktree] = useSavedSetting("newSession.fetchFirst");
  return (
    <SettingsPageBody>
      <SettingsGroup title="New worktrees">
        <WorktreeFolder />
        <BranchNames />
        <SettingsRow
          name="Fetch first"
          description="Start from the newest version of the branch"
          control={(id) => (
            <Switch
              aria-labelledby={id}
              checked={fetchBeforeWorktree}
              onCheckedChange={setFetchBeforeWorktree}
            />
          )}
        />
        {available && (
          <SwitchSetting
            setting={prepareWorktrees}
            name="Prepare worktrees while typing"
            description="Uses disk space before Send. Unused copies are cleared after five minutes."
          />
        )}
      </SettingsGroup>
      <SettingsGroup title="Clean up">
        <Cleanup />
        <NumberSetting
          setting={worktreeIdleDays}
          name="Suggest worktrees not used for"
          description="They are never removed for this alone"
          max={365}
          unit="days"
          keepRefused
        />
        <SwitchSetting
          setting={worktreeSweep}
          name="Remove merged ones by itself"
          description="Once a day, with their branches, and only when everything is committed and pushed"
        />
      </SettingsGroup>
    </SettingsPageBody>
  );
}
