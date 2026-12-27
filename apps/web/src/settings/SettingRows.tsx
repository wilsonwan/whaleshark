import type { ReactNode } from "react";
import { plainText } from "../git/paths";
import { Input } from "../ui/Input";
import { Select, type SelectItem } from "../ui/SearchSelect";
import { Switch } from "../ui/Switch";
import { useSelectAction } from "../ui/useSelectAction";
import { OnlyHere } from "./OnlyHere";
import { SettingsRow } from "./SettingsGroup";
import type { Own } from "./scope";
import { settingFailure, useDraft, useSetting, type Setting, type SettingState } from "./setting";
import { UpdateHere } from "../connection";

interface Names {
  name: string;
  description?: ReactNode;
}

export function SettingRow<Value>({
  name,
  description,
  state,
  error = null,
  control,
  below,
}: Names & {
  state: SettingState<Value>;
  error?: string | null;
  control?: (nameId: string) => ReactNode;
  below?: (nameId: string) => ReactNode;
}) {
  return (
    <SettingsRow
      name={name}
      description={description && <span className="whitespace-normal">{description}</span>}
      lines={state.lines}
      note={
        state.outdated !== undefined ? (
          <UpdateHere machine={state.outdated} />
        ) : (
          state.onlyHere && (
            <OnlyHere disabled={state.disabled} onFollow={() => void state.follow()} />
          )
        )
      }
      failure={error ?? state.failure}
      control={(id) => (
        <div className="flex items-center gap-2">
          {state.saving && (
            <span role="status" className="text-small text-muted">
              Saving…
            </span>
          )}
          {control?.(id)}
        </div>
      )}
      below={below}
    />
  );
}

export function SwitchSetting({
  setting,
  own,
  computer,
  ...names
}: Names & { setting: Setting<boolean>; own?: Own; computer?: string }) {
  const state = useSetting(setting, own);
  return (
    <SettingRow
      {...names}
      state={state}
      error={settingFailure(state, computer)}
      control={(id) => (
        <Switch
          aria-labelledby={id}
          checked={state.value === true}
          mixed={state.mixed}
          disabled={state.disabled}
          aria-busy={state.saving}
          onCheckedChange={(next) => void state.write(next)}
        />
      )}
    />
  );
}

export function SelectSetting<Value extends string>({
  setting,
  items,
  ...names
}: Names & { setting: Setting<Value>; items: readonly SelectItem<Value>[] }) {
  const state = useSetting(setting);
  const { wrapper, run } = useSelectAction();
  const { value } = state;
  const shown =
    value === undefined || items.some((item) => item.value === value)
      ? items
      : [{ value, label: setting.show?.(value) ?? value, disabled: true }, ...items];
  return (
    <SettingRow
      {...names}
      state={state}
      control={(id) => (
        <div ref={wrapper}>
          <Select
            aria-labelledby={id}
            aria-busy={state.saving || undefined}
            className="w-56"
            items={shown}
            value={value ?? null}
            placeholder={state.mixed ? "Mixed" : "Not available"}
            disabled={state.disabled}
            onValueChange={(next) => void run(() => state.write(next))}
          />
        </div>
      )}
    />
  );
}

export function NumberSetting({
  setting,
  max,
  unit,
  fallback,
  keepRefused,
  ...names
}: Names & {
  setting: Setting<number>;
  max: number;
  /** Follows the field. */
  unit?: string;
  /** Shown while the server does not give a value. */
  fallback?: number;
  keepRefused?: boolean;
}) {
  const state = useSetting(setting);
  const range = `Enter a whole number from 1 to ${max}${unit ? ` ${unit}` : ""}.`;
  const draft = useDraft<number>(setting, state, {
    keepRefused,
    parse: (text) => {
      const value = Number(text);
      return /^\d+$/.test(text) && value >= 1 && value <= max ? { value } : { error: range };
    },
  });
  return (
    <SettingRow
      {...names}
      state={state}
      error={draft.error}
      control={(id) =>
        (state.known || fallback !== undefined) && (
          <div className="flex items-center gap-2">
            <div className="w-18">
              <Input
                className="text-center"
                inputMode="numeric"
                aria-labelledby={id}
                disabled={state.disabled}
                readOnly={!state.known}
                aria-invalid={!!draft.error}
                aria-busy={state.saving}
                placeholder={state.mixed ? "Mixed" : undefined}
                value={state.known ? draft.text : String(fallback)}
                onChange={(event) => {
                  const text = event.currentTarget.value;
                  if (text.length > String(max).length || plainText(text) !== text)
                    draft.reject(range);
                  else draft.type(text);
                }}
                onBlur={() => void draft.commit()}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  void draft.commit();
                }}
              />
            </div>
            {unit}
          </div>
        )
      }
    />
  );
}
