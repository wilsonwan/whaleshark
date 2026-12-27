import type { ColourTheme } from "@whaleshark/protocol";
import { useRef, useState } from "react";
import { sameValue, useSavedSetting } from "../saved-settings";
import { newKey } from "../sessions";
import {
  chosen,
  customThemes,
  derive,
  exportTheme,
  fields,
  importTheme,
  presets,
  saveCustomTheme,
  useAppearance,
} from "../theme";
import { Button } from "../ui/Button";
import { ConfirmRemoval } from "../ui/Dialog";
import { giveFile } from "../ui/give-file";
import { Input } from "../ui/Input";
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
  const [draft, setDraft] = useState<ColourTheme>();
  const [editing, edit] = useState<{ id: string; original: ColourTheme }>();
  const [error, fail] = useState("");
  const file = useRef<HTMLInputElement>(null);
  function begin(theme: ColourTheme, existing?: string) {
    fail("");
    edit(existing ? { id: existing, original: theme } : undefined);
    const taken = [...presets.light, ...presets.dark, ...customThemes().values()];
    const base = theme.name.trim();
    let name = base;
    for (let copy = 1; !existing && taken.some((item) => item.name === name); copy++) {
      const suffix = copy === 1 ? " copy" : " copy " + copy;
      name = base.slice(0, 64 - suffix.length) + suffix;
    }
    setDraft({ ...theme, name });
  }
  async function load(input: HTMLInputElement) {
    const selected = input.files?.[0];
    input.value = "";
    if (!selected) return;
    try {
      begin(importTheme(await selected.text()));
    } catch (reason) {
      fail(reason instanceof Error ? reason.message : "Could not read the file.");
    }
  }
  function keep(theme: ColourTheme) {
    if (!draft) return;
    const latest = customThemes();
    if (editing) {
      const saved = latest.get(editing.id);
      if (!sameValue(saved, editing.original)) {
        begin(draft);
        return fail(
          saved
            ? "This theme changed elsewhere. Save again to keep a copy."
            : "This theme was deleted elsewhere. Save again to keep a copy.",
        );
      }
    }
    const name = theme.name.trim();
    const rest = [...latest].filter(([id]) => id !== editing?.id).map(([, item]) => item);
    if (!name || name.length > 64 || /\p{Cc}/u.test(name))
      return fail("Use a name of 1 to 64 characters.");
    if ([...presets.light, ...presets.dark, ...rest].some((item) => item.name === name))
      return fail("Choose a different name.");
    if (rest.length >= 64) return fail("Delete a theme to make room.");
    const id = editing?.id ?? newKey();
    saveCustomTheme(id, { ...theme, name });
    save[theme.scheme](id);
    setDraft(undefined);
    fail("");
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
        const current = draft?.scheme === scheme ? draft : undefined;
        const result = current && derive(current);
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
                      if (editing?.id === selected) setDraft(undefined);
                      saveCustomTheme(selected, null);
                      save[scheme]("Original");
                    }}
                  />
                )}
              </div>
            )}
            below={(id) => (
              <>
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
                {current && result && (
                  <div className="mt-2 flex flex-col gap-3 rounded-card border border-line p-3">
                    <div className="flex items-center gap-3">
                      <Input
                        aria-label="Theme name"
                        placeholder="Name"
                        maxLength={64}
                        value={current.name}
                        onChange={(e) => setDraft({ ...current, name: e.target.value })}
                      />
                      <Preview theme={result.adjusted} />
                    </div>
                    <div className="flex flex-wrap justify-between gap-2">
                      {fields.map((key) => (
                        <label key={key} className="flex items-center gap-1 text-small">
                          <input
                            type="color"
                            className="size-7"
                            value={current[key]}
                            onChange={(e) => setDraft({ ...current, [key]: e.target.value })}
                          />
                          {key.charAt(0).toUpperCase() + key.slice(1)}
                        </label>
                      ))}
                    </div>
                    {result.changed && (
                      <p role="status" className="text-small text-muted">
                        Colours adjusted for readable text.
                      </p>
                    )}
                    {warning}
                    <div className="flex justify-end gap-2">
                      <Button
                        size="small"
                        onClick={() => {
                          setDraft(undefined);
                          fail("");
                        }}
                      >
                        Cancel
                      </Button>
                      <Button size="small" variant="primary" onClick={() => keep(result.adjusted)}>
                        Save theme
                      </Button>
                    </div>
                  </div>
                )}
              </>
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
        {!draft && warning}
      </div>
    </div>
  );
}
