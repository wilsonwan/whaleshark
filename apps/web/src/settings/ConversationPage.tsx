import { savedSettings } from "@whaleshark/protocol";
import { useSavedSetting } from "../saved-settings/store";
import { Select, type SelectItem } from "../ui/Select";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";

const pauses = savedSettings["conversation.pause"];
const pauseItems: SelectItem<string>[] = pauses.values.map((ms) => ({
  value: String(ms),
  label: `${(ms / 1000).toLocaleString("en", { minimumFractionDigits: 1 })} seconds`,
}));
const readItems = [
  { value: "full", label: "In full" },
  { value: "first", label: "Only the first part" },
] as const;

export function ConversationPage() {
  const [pause, setPause] = useSavedSetting("conversation.pause");
  const [read, setRead] = useSavedSetting("conversation.read");
  return (
    <SettingsPageBody>
      <p className="text-muted">
        Talk with a session. It sends what you say when you pause, and reads the answer aloud.
      </p>
      <SettingsGroup title="Voice conversation">
        <SettingsRow
          name="Pause that ends a message"
          control={(id) => (
            <Select
              aria-labelledby={id}
              items={pauseItems}
              value={String(pause)}
              onValueChange={(value) => setPause(pauses.read(Number(value)) ?? pauses.initial)}
              className="w-40"
            />
          )}
        />
        <SettingsRow
          name="Read answers"
          description="Never code blocks, tables, steps or tool calls"
          control={(id) => (
            <Select
              aria-labelledby={id}
              items={readItems}
              value={read}
              onValueChange={setRead}
              className="w-48"
            />
          )}
        />
      </SettingsGroup>
    </SettingsPageBody>
  );
}
