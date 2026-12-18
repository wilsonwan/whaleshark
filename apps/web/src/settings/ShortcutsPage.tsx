import { useState } from "react";
import { commands } from "../commands/registry";
import { Input } from "../ui/Input";
import { KeyHint } from "../ui/KeyHint";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";

const withShortcuts = commands.filter((command) => command.shortcut);

/** The commands whose title or keys hold every word of the query, in registry order. */
export function findShortcuts(query: string) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return withShortcuts.filter((command) => {
    const text = `${command.title} ${command.shortcut}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** Every command that has a shortcut, in registry order. Read only. */
export function ShortcutsPage() {
  const [query, setQuery] = useState("");
  const shown = findShortcuts(query);
  return (
    <SettingsPageBody>
      <Input
        type="search"
        aria-label="Search shortcuts"
        placeholder="Search shortcuts…"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <SettingsGroup title="Keyboard shortcuts">
        {shown.length === 0 && (
          <p role="status" className="px-3.5 py-1.5 text-small text-muted">
            No shortcut matches.
          </p>
        )}
        {shown.map((command) => (
          <SettingsRow
            key={command.id}
            name={command.title}
            control={() => <KeyHint>{command.shortcut}</KeyHint>}
          />
        ))}
      </SettingsGroup>
    </SettingsPageBody>
  );
}
