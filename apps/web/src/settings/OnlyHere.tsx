import type { FollowedSetting } from "@whaleshark/protocol";
import { useState } from "react";
import { plainText } from "../git";
import type { MachineSettings, Outcome, SessionSource, SettingsChange } from "../sessions";
import { Button } from "../ui/Button";
import { useScope } from "./scope";

/** Marks a setting with a value for one computer only, and leads back to the shared one. */
export function OnlyHere({
  disabled,
  onFollow,
  computer,
}: {
  computer?: string;
  disabled: boolean;
  onFollow: () => void;
}) {
  return (
    <span className="mt-1 flex flex-wrap items-center gap-2 text-small text-muted">
      Only on {computer ?? "this computer"}
      <Button size="small" disabled={disabled} onClick={onFollow}>
        Use the shared value{computer && " on " + computer}
      </Button>
    </span>
  );
}

/**
 * Whether settings that a page holds for one computer are shared with the others, with a way to
 * change that. Nothing where the server does not share them, or with nobody to share with.
 */
export function SharedOrOnlyHere({
  source,
  settings,
  names,
  value,
  shared,
  disabled = false,
  computer,
}: {
  computer?: string;
  source: SessionSource;
  settings: MachineSettings | null | undefined;
  names: FollowedSetting[];
  /** The settings as they are, to keep for the computer. */
  value: SettingsChange;
  /** Says that they are shared. */
  shared: string;
  disabled?: boolean;
}) {
  const { several } = useScope();
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  if (!settings?.onlyHere) return null;
  const isOnlyHere = names.some((name) => settings.onlyHere?.includes(name));
  if (!isOnlyHere && !several) return null;
  async function run(change: Promise<Outcome<void>>) {
    setSaving(true);
    setFailure(null);
    const outcome = await change;
    setSaving(false);
    if (!outcome.ok) setFailure(plainText(outcome.failure.message));
  }
  return (
    <div className="text-small text-muted">
      {isOnlyHere ? (
        <OnlyHere
          computer={computer}
          disabled={disabled || saving}
          onFollow={() => void run(source.followSharedSettings(names))}
        />
      ) : (
        <p className="flex flex-wrap items-center gap-2">
          {shared}
          <Button
            size="small"
            disabled={disabled || saving}
            onClick={() => void run(source.updateSettings({ ...value, scope: "here" }))}
          >
            Keep for {computer ?? "this computer"} only
          </Button>
        </p>
      )}
      {failure && (
        <p role="alert" className="text-error wrap-anywhere">
          {computer && computer + ": "}
          {failure}
        </p>
      )}
    </div>
  );
}
