import {
  defaultRecognitionOptions,
  unloadMinutes,
  type DictationState,
  type RecognitionOptions,
} from "@whaleshark/protocol";
import { useState, type ReactNode } from "react";
import {
  dictationMessage,
  type DictationChange,
  useDictationOf,
  useDictationSource,
} from "../dictation";
import { Select } from "../ui/Select";
import { Switch } from "../ui/Switch";
import { Button } from "../ui/Button";
import { SettingsMore, SettingsRow } from "./SettingsGroup";

const delays = [
  ...unloadMinutes.map((minutes) => ({
    value: String(minutes),
    label: minutes === 0 ? "Immediately" : minutes === 60 ? "1 hour" : `${minutes} minutes`,
  })),
  { value: "never", label: "Never" },
];
const names = new Intl.DisplayNames(["en"], { type: "language" });
type Field = keyof RecognitionOptions | "unload";
const switches = [
  ["translateToEnglish", "Translate speech into English"],
  ["filterSilence", "Filter silence"],
  ["removeFillers", "Remove hesitation words"],
  ["liveText", "Show words while speaking"],
] as const;

export function RecognitionRows({
  state,
  cloud,
  children,
}: {
  state: DictationState;
  cloud: boolean;
  children: ReactNode;
}) {
  const source = useDictationSource();
  const status = useDictationOf(source);
  const [actions, setActions] = useState<
    Partial<Record<Field, { pending: boolean; failure: string | null }>>
  >({});
  const update =
    status.status === "available" && status.options
      ? null
      : "Update the server on this computer to use this setting.";
  async function save(field: Field, change?: DictationChange) {
    if (update || actions[field]?.pending) return;
    setActions((prev) => ({ ...prev, [field]: { pending: true, failure: null } }));
    const result = await (change ? source.configure(change) : source.unload());
    setActions((prev) => ({
      ...prev,
      [field]: {
        pending: false,
        failure: result.ok ? null : dictationMessage(result.failure.message),
      },
    }));
  }
  const model = state.models.find((item) => item.id === state.model);
  const codes = model?.languageCodes ?? [];
  const fixed = !codes.length && model?.languages === "English";
  const languageReason =
    update ??
    (fixed
      ? "This model recognises only English."
      : !codes.length
        ? "This model detects the language automatically."
        : null);
  const languages = [
    { value: "auto", label: fixed ? "English" : "Automatic" },
    ...codes
      .map((value) => ({ value, label: names.of(value) ?? value }))
      .sort((a, b) => a.label.localeCompare(b.label)),
  ];
  const loading = state.engine.state === "loading" || state.engine.state === "starting";
  const ready = state.engine.state === "ready";
  const busy = state.dictating || state.engineBusy === true;
  const memory = loading
    ? "Loading the model."
    : busy
      ? "Model in use."
      : ready
        ? "Model loaded."
        : "No model loaded.";
  const delay = state.unloadAfterMinutes === undefined ? 15 : state.unloadAfterMinutes;
  return (
    <>
      {!cloud && (
        <div className="-mx-3.5">
          <SettingsRow
            name="Spoken language"
            description={languageReason}
            failure={actions.language?.failure ?? null}
            control={(id) => (
              <Select
                aria-labelledby={id}
                className="w-52"
                items={languages}
                value={state.language ?? "auto"}
                disabled={!!languageReason || !!actions.language?.pending}
                onValueChange={(value) =>
                  void save("language", { language: value === "auto" ? null : value })
                }
              />
            )}
          />
        </div>
      )}
      <SettingsMore label="More recognition options">
        {switches.map(([field, label]) => {
          if (cloud && (field === "translateToEnglish" || field === "liveText")) return null;
          const limit =
            field === "translateToEnglish" && !model?.canTranslateToEnglish
              ? "This model cannot translate speech into English."
              : field === "liveText" && !model?.liveText
                ? "This model does not show words while you speak."
                : null;
          return (
            <SettingsRow
              key={field}
              name={label}
              description={
                update ??
                limit ??
                (field === "removeFillers"
                  ? "Removes “um” and “uh” when the speech is clearly English."
                  : null)
              }
              failure={actions[field]?.failure ?? null}
              control={(id) => (
                <Switch
                  aria-labelledby={id}
                  checked={!limit && (state[field] ?? defaultRecognitionOptions[field])}
                  disabled={!!update || !!limit || !!actions[field]?.pending}
                  onCheckedChange={(value) => void save(field, { [field]: value })}
                />
              )}
            />
          );
        })}
        {!cloud && (
          <>
            {children}
            <SettingsRow
              name="Free model memory after"
              description={update ?? memory}
              failure={actions.unloadAfterMinutes?.failure ?? actions.unload?.failure ?? null}
              control={(id) => (
                <div className="flex flex-wrap items-center gap-2">
                  <Select
                    aria-labelledby={id}
                    items={delays}
                    value={delay === null ? "never" : String(delay)}
                    disabled={!!update || !!actions.unloadAfterMinutes?.pending}
                    onValueChange={(value) =>
                      void save("unloadAfterMinutes", {
                        unloadAfterMinutes:
                          unloadMinutes.find((minutes) => String(minutes) === value) ?? null,
                      })
                    }
                  />
                  <Button
                    disabled={!!update || !ready || busy || !!actions.unload?.pending}
                    onClick={() => void save("unload")}
                  >
                    Unload now
                  </Button>
                </div>
              )}
            />
          </>
        )}
      </SettingsMore>
    </>
  );
}
