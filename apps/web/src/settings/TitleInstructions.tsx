import { machineSettingsError } from "../sessions";
import { gitTextRulesLook } from "./GitTextPage";
import { titleInstructions } from "./machine-settings";
import { useTitleInstructionsAvailable } from "./scope";
import { useDraft, useSetting, type Parsed } from "./setting";
import { SettingRow } from "./SettingRows";

export function parseTitleInstructions(text: string): Parsed<string> {
  const error = machineSettingsError({ titleInstructions: text });
  return error ? { error } : { value: text.trim() ? text : "" };
}

export function TitleInstructionsField({
  id,
  value,
  mixed,
  disabled,
  saving,
  invalid,
  type,
  commit,
}: {
  id: string;
  value: string;
  mixed: boolean;
  disabled?: boolean;
  saving: boolean;
  invalid: boolean;
  type: (text: string) => void;
  commit: () => Promise<void>;
}) {
  return (
    <textarea
      aria-labelledby={id}
      aria-invalid={invalid || undefined}
      rows={4}
      className={gitTextRulesLook}
      disabled={disabled && !saving}
      readOnly={saving}
      placeholder={mixed ? "Mixed" : "Use short German titles without a full stop."}
      value={value}
      onChange={(event) => type(event.currentTarget.value)}
      onBlur={() => void commit()}
    />
  );
}

export function TitleInstructionsSetting() {
  const available = useTitleInstructionsAvailable();
  const state = useSetting(titleInstructions);
  const draft = useDraft(
    titleInstructions,
    { ...state, write: (value) => state.write(value, () => value) },
    { keepRefused: true, parse: parseTitleInstructions },
  );
  if (!available || !state.known) return null;
  return (
    <SettingRow
      name="Title instructions"
      description="These apply to new sessions and when you choose “Suggest a new name”. If your agent can’t follow them, choose a title writer above."
      state={state}
      error={draft.error}
      below={(id) => (
        <TitleInstructionsField
          id={id}
          value={draft.text}
          mixed={state.mixed && !draft.edited}
          disabled={state.disabled}
          saving={state.saving}
          invalid={!!(draft.error || state.failure)}
          type={(text) => draft.type(text)}
          commit={() => draft.commit()}
        />
      )}
    />
  );
}
