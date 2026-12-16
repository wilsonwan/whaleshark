import {
  changeConversationSettings,
  pauses,
  useConversationSettings,
} from "../conversation/settings";
import { Select, type SelectItem } from "../ui/Select";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";

const pauseItems: SelectItem<string>[] = pauses.map((ms) => ({
  value: String(ms),
  label: `${(ms / 1000).toLocaleString("en", { minimumFractionDigits: 1 })} seconds`,
}));
const readItems: SelectItem<string>[] = [
  { value: "full", label: "In full" },
  { value: "first", label: "Only the first part" },
];

export function ConversationPage() {
  const settings = useConversationSettings();
  return (
    <SettingsPageBody>
      <p className="text-muted">
        A voice conversation listens in a session, sends what you say when you pause, and reads the
        answer. It uses Dictation and Read aloud as set on their pages.
      </p>
      <SettingsGroup title="Voice conversation">
        <SettingsRow
          name="Pause that ends a message"
          control={(id) => (
            <Select
              aria-labelledby={id}
              items={pauseItems}
              value={String(settings.pauseMs)}
              onValueChange={(value) => changeConversationSettings({ pauseMs: Number(value) })}
              className="w-40"
            />
          )}
        />
        <SettingsRow
          name="Read answers"
          description="Code blocks, tables, steps and tool calls are never read."
          control={(id) => (
            <Select
              aria-labelledby={id}
              items={readItems}
              value={settings.read}
              onValueChange={(value) =>
                changeConversationSettings({ read: value === "first" ? "first" : "full" })
              }
              className="w-48"
            />
          )}
        />
      </SettingsGroup>
    </SettingsPageBody>
  );
}
