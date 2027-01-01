import { gitAutoPullFeature, gitTextRulesSchema, type GitTextStyle } from "@whaleshark/protocol";
import { ShortWriterRows } from "./TitleWriter";
import { UpdateHere } from "../connection";
import { hasFeature, machineSettingsError, ready } from "../sessions";
import { cx, disabledLook, fieldLook } from "../ui/classes";
import { Select } from "../ui/Select";
import { useSelectAction } from "../ui/useSelectAction";
import {
  dropAgentCredit,
  gitAutoPull,
  gitTextRules,
  gitTextStyle,
  gitTextStyleItems,
  pullRequestTemplate,
} from "./machine-settings";
import { useTargets } from "./scope";
import { useDraft, useSetting } from "./setting";
import { SettingRow, SwitchSetting } from "./SettingRows";
import { SettingsGroup, SettingsPageBody } from "./SettingsGroup";

export const gitTextRulesExample =
  "For example: Start every title with the ticket number from the branch name.";

const styleLines: Record<GitTextStyle, string> = {
  repository: "Written like the earlier commits",
  conventional: "The kind of work comes first, like feat: add search",
  custom: "Written the way your rules say",
};

/** What a style does. Own rules without a word do nothing yet. */
export const gitTextStyleLine = (style: GitTextStyle, rules: string) =>
  style === "custom" && rules.trim() === ""
    ? "Written like the earlier commits until you write a rule below"
    : styleLines[style];

/** Why the rules cannot be saved, or null. */
export const gitTextRulesError = (rules: string) =>
  gitTextRulesSchema.safeParse(rules).success
    ? null
    : machineSettingsError({ gitTextRules: rules });

const parseRules = (text: string) => {
  const error = gitTextRulesError(text);
  return error ? { error } : { value: text };
};

export const gitTextRulesLook = cx(
  fieldLook,
  "field-sizing-content block max-h-80 min-h-24 w-full resize-y px-3 py-2 text-small",
  disabledLook,
);

function Rules() {
  const state = useSetting(gitTextRules);
  const draft = useDraft<string>(gitTextRules, state, { keepRefused: true, parse: parseRules });
  return (
    <SettingRow
      name="Your rules"
      description="For commit messages, and for the titles and descriptions of pull requests"
      state={{ ...state, lines: state.mixed || state.apart.length > 0 ? state.lines : [] }}
      error={draft.error}
      below={(id) => (
        <textarea
          aria-labelledby={id}
          rows={4}
          className={gitTextRulesLook}
          disabled={state.disabled && !state.saving}
          readOnly={state.saving}
          placeholder={state.mixed ? "Mixed" : gitTextRulesExample}
          value={draft.text}
          onChange={(event) => draft.type(event.currentTarget.value)}
          onBlur={() => void draft.commit()}
        />
      )}
    />
  );
}

function Style() {
  const state = useSetting(gitTextStyle);
  const rules = useSetting(gitTextRules);
  const { wrapper, run } = useSelectAction();
  const { value } = state;
  return (
    <>
      <SettingRow
        name="Style"
        description={
          value ? gitTextStyleLine(value, rules.mixed ? "Mixed" : (rules.value ?? "")) : undefined
        }
        state={state}
        control={(id) => (
          <div ref={wrapper}>
            <Select
              aria-labelledby={id}
              aria-busy={state.saving || undefined}
              className="w-auto"
              items={gitTextStyleItems}
              value={value ?? null}
              placeholder={state.mixed ? "Mixed" : "Not available"}
              disabled={state.disabled}
              onValueChange={(next) => void run(() => state.write(next))}
            />
          </div>
        )}
      />
      {value === "custom" && <Rules />}
    </>
  );
}

export function GitTextPage() {
  const connected = useTargets(false).filter(
    ({ connection, settings }) => ready(connection) && settings,
  );
  const automatic = connected.filter(
    ({ connection, settings }) =>
      hasFeature(connection, gitAutoPullFeature) && settings?.gitAutoPull !== undefined,
  );
  const [older] = connected;
  if (
    older &&
    !automatic.length &&
    !connected.some(({ settings }) => settings?.gitTextStyle !== undefined)
  )
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-ui text-muted">
          Update the server on {older.name} to choose how commits and pull requests are written.
        </p>
        <UpdateHere machine={older.machine} />
      </div>
    );
  return (
    <SettingsPageBody>
      <SettingsGroup
        title="How texts are written"
        note={
          <p className="text-small text-muted">You can still change each text before it is used.</p>
        }
      >
        <ShortWriterRows field="gitTextWriter" />
        <Style />
      </SettingsGroup>
      <SettingsGroup title="Pull requests">
        <SwitchSetting
          setting={pullRequestTemplate}
          name="Use the repository's template"
          description="Suggested descriptions fill in the pull request template"
        />
        <SwitchSetting
          setting={dropAgentCredit}
          name="Leave out agent credit"
          description="Takes lines that credit an agent out of merge and squash messages. People stay, and so do the commits of a rebase."
        />
      </SettingsGroup>
      {automatic.length > 0 && (
        <SettingsGroup title="Default branch">
          {automatic.map(({ machine, name }) => (
            <SwitchSetting
              key={machine}
              own={machine ?? true}
              setting={gitAutoPull}
              name={`Keep the default branch up to date${connected.length > 1 ? " on " + name : ""}`}
              description="Updates clean, idle folders from their remote without creating a merge commit."
            />
          ))}
        </SettingsGroup>
      )}
    </SettingsPageBody>
  );
}
