import { savedSettings, type SavedSettingValue } from "@whaleshark/protocol";
import { useSavedSetting } from "../saved-settings";
import { SegmentedControl } from "../ui/SegmentedControl";
import { SettingsGroup, SettingsRow } from "./SettingsGroup";

const colourLabels: Record<SavedSettingValue<"changes.colours">, string> = {
  "red-green": "Red and green",
  "blue-orange": "Blue and orange",
};
const startLabels: Record<SavedSettingValue<"changes.start">, string> = {
  auto: "Automatic",
  open: "Open",
  folded: "Folded",
};
const colourOptions = savedSettings["changes.colours"].values.map((value) => ({
  value,
  label: colourLabels[value],
}));
const startOptions = savedSettings["changes.start"].values.map((value) => ({
  value,
  label: startLabels[value],
}));

export function ChangeSettings() {
  const [colours, setColours] = useSavedSetting("changes.colours");
  const [start, setStart] = useSavedSetting("changes.start");
  return (
    <SettingsGroup title="Changes">
      <SettingsRow
        name="Added and removed lines"
        description="The colours of changes and their line counts"
        control={(id) => (
          <SegmentedControl
            aria-labelledby={id}
            options={colourOptions}
            value={colours}
            onValueChange={setColours}
          />
        )}
        below={() => <ChangeSample />}
      />
      <SettingsRow
        name="How files start"
        description="Automatic opens files in Changes and folds those in pull requests. Files you marked as read stay folded."
        control={(id) => (
          <SegmentedControl
            aria-labelledby={id}
            options={startOptions}
            value={start}
            onValueChange={setStart}
          />
        )}
      />
    </SettingsGroup>
  );
}

function ChangeSample() {
  return (
    <div
      aria-hidden
      data-change-sample
      className="flex flex-col overflow-hidden rounded-card border border-line font-mono text-code"
    >
      <div className="flex gap-2 px-3 py-1 font-sans text-small">
        <span className="min-w-0 flex-1 truncate text-muted">greeting.ts</span>
        <span className="text-diff-add-fg">+12</span>
        <span className="text-diff-del-fg">−3</span>
      </div>
      <p className="flex gap-2 bg-diff-del px-3">
        <span className="text-diff-del-fg">−</span>
        <span className="min-w-0 wrap-anywhere">
          say(<span className="rounded-mark bg-diff-del-word">"Hello"</span>)
        </span>
      </p>
      <p className="flex gap-2 bg-diff-add px-3">
        <span className="text-diff-add-fg">+</span>
        <span className="min-w-0 wrap-anywhere">
          say(<span className="rounded-mark bg-diff-add-word">"Good morning"</span>)
        </span>
      </p>
    </div>
  );
}
