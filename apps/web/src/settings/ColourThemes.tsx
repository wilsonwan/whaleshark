import { useThemeEditor } from "./ThemeEditor";
import { useRef, useState } from "react";
import { useSavedSetting } from "../saved-settings";
import {
  chosen,
  customThemes,
  type ColourTheme,
  exportTheme,
  importTheme,
  presets,
  saveCustomTheme,
  useAppearance,
} from "../theme";
import { Button } from "../ui/Button";
import { ConfirmRemoval } from "../ui/Dialog";
import { giveFile } from "../ui/give-file";
import { SettingsRow } from "./SettingsGroup";

function Preview({ theme }: { theme: ColourTheme }) {
  return (
    <span
      aria-hidden
      className="block rounded-row border p-1.5 pl-5"
      style={{ backgroundColor: theme.background, borderColor: theme.border }}
    >
      <span
        className="flex h-9 items-center justify-between gap-2 rounded-mark border px-2"
        style={{ backgroundColor: theme.surface, color: theme.text, borderColor: theme.border }}
      >
        <span className="text-base font-semibold">Aa</span>
        <span className="h-2 w-6 rounded-full" style={{ backgroundColor: theme.accent }} />
      </span>
    </span>
  );
}

export function ColourThemes() {
  useAppearance();
  const own = customThemes();
  const [light, saveLight] = useSavedSetting("theme.light");
  const [dark, saveDark] = useSavedSetting("theme.dark");
  const themes = { light, dark, own };
  const save = { light: saveLight, dark: saveDark };
  const { begin, deleted } = useThemeEditor();
  const [error, fail] = useState("");
  const file = useRef<HTMLInputElement>(null);
  async function load(input: HTMLInputElement) {
    const selected = input.files?.[0];
    input.value = "";
    if (!selected) return;
    try {
      begin(importTheme(await selected.text()));
      fail("");
    } catch (reason) {
      fail(reason instanceof Error ? reason.message : "Could not read the file.");
    }
  }
  const warning = error && (
    <p role="alert" className="text-small text-error">
      {error}
    </p>
  );
  return (
    <div className="pb-1">
      {(["light", "dark"] as const).map((scheme) => {
        const active = chosen(themes, scheme);
        const selected = themes[scheme];
        const custom = own.get(selected) === active;
        return (
          <SettingsRow
            key={scheme}
            name={scheme === "light" ? "Light theme" : "Dark theme"}
            control={() => (
              <div className="flex flex-wrap">
                {custom && (
                  <Button size="small" variant="quiet" onClick={() => begin(active, selected)}>
                    Edit
                  </Button>
                )}
                <Button size="small" variant="quiet" onClick={() => begin(active)}>
                  {custom ? "Copy" : "Make your own"}
                </Button>
                <Button
                  size="small"
                  variant="quiet"
                  onClick={() =>
                    giveFile(
                      active.name + ".json",
                      new Blob([exportTheme(active)], { type: "application/json" }),
                    )
                  }
                >
                  Export
                </Button>
                {custom && (
                  <ConfirmRemoval
                    key={selected}
                    trigger={
                      <Button size="small" variant="quiet">
                        Delete
                      </Button>
                    }
                    title={`Delete ${active.name}?`}
                    action="Delete theme"
                    onConfirm={() => {
                      deleted(selected);
                      saveCustomTheme(selected, null);
                      save[scheme]("Original");
                    }}
                  />
                )}
              </div>
            )}
            below={(id) => (
              <div
                role="group"
                aria-labelledby={id}
                className="grid grid-cols-2 gap-2 sm:grid-cols-4"
              >
                {[
                  ...presets[scheme].map((item) => [item.name, item] as const),
                  ...[...own].filter(([, item]) => item.scheme === scheme),
                ].map(([key, item]) => (
                  <button
                    type="button"
                    key={key}
                    aria-pressed={active === item}
                    className="min-w-0 rounded-card border-2 border-transparent p-0.5 text-small hover:bg-hover aria-pressed:border-accent aria-pressed:font-semibold"
                    onClick={() => save[scheme](key)}
                  >
                    <Preview theme={item} />
                    <span className="block truncate py-0.5">{item.name}</span>
                  </button>
                ))}
              </div>
            )}
          />
        );
      })}
      <div className="flex items-center gap-3 px-3.5">
        <input
          hidden
          ref={file}
          type="file"
          accept=".json,.jsonc"
          onChange={(e) => void load(e.target)}
        />
        <Button size="small" onClick={() => file.current?.click()}>
          Import theme
        </Button>
        {warning}
      </div>
    </div>
  );
}
