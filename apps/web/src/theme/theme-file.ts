import { colourThemeSchema } from "@whaleshark/protocol";
import { luminance, presets, terminalNames, type ColourTheme } from "./colours";

const editorKeys = terminalNames.map(
  (name) => "terminal.ansi" + name[0]!.toUpperCase() + name.slice(1),
);

export function exportTheme({ terminal, selection, ...theme }: ColourTheme) {
  const base = colourThemeSchema.parse(theme);
  if (!terminal) return JSON.stringify({ ...base, selection }, null, 2);
  return JSON.stringify(
    {
      name: base.name,
      selection,
      colors: {
        "editor.background": base.surface,
        "editor.foreground": base.text,
        "sideBar.background": base.background,
        focusBorder: base.accent,
        "panel.border": base.border,
        ...Object.fromEntries(editorKeys.map((key, i) => [key, terminal[i] ?? undefined])),
      },
    },
    null,
    2,
  );
}

function opaque(value: unknown) {
  if (typeof value !== "string") return;
  if (/^#[\da-f]{3}f?$/i.test(value))
    return (
      "#" +
      value
        .slice(1, 4)
        .split("")
        .map((c) => c + c)
        .join("")
    );
  if (/^#[\da-f]{6}(?:ff)?$/i.test(value)) return value.slice(0, 7);
}

export function importTheme(source: string): ColourTheme {
  let value: unknown;
  try {
    const json = source.replace(/"(?:[^"\\]|\\.)*"|\/\/[^\n\r]*|\/\*[\s\S]*?\*\//g, (part) =>
      part.startsWith("/") ? " " : part,
    );
    value = JSON.parse(
      json.replace(/"(?:[^"\\]|\\.)*"|,(?=\s*[}\]])/g, (part) => (part === "," ? "" : part)),
    );
  } catch {
    throw new Error("This file is not valid JSON.");
  }
  let selection: string | undefined;
  if (value && typeof value === "object" && "selection" in value) {
    const { selection: colour, ...rest } = value;
    if (typeof colour === "string" && /^#[\da-f]{6}$/i.test(colour)) selection = colour;
    value = rest;
  }
  const own = colourThemeSchema.safeParse(value);
  if (own.success) return selection ? { ...own.data, selection } : own.data;
  if (
    !value ||
    typeof value !== "object" ||
    !("colors" in value) ||
    !value.colors ||
    typeof value.colors !== "object"
  )
    throw new Error("Choose a theme with a name, a light or dark scheme and five hex colours.");
  const colours = value.colors as Record<string, unknown>;
  const pick = (...keys: string[]) => keys.map((key) => opaque(colours[key])).find(Boolean);
  const surface = pick("editor.background");
  const text = pick("editor.foreground", "foreground");
  if (!surface || !text)
    throw new Error("The editor needs solid hex colours for its background and text.");
  const scheme = luminance(surface) < 0.18 ? "dark" : "light";
  const name = "name" in value ? value.name : "Imported";
  const parsed = colourThemeSchema.safeParse({
    name,
    scheme,
    surface,
    text,
    background: pick("sideBar.background", "activityBar.background") ?? surface,
    accent:
      pick("focusBorder", "textLink.foreground", "button.background") ?? presets[scheme][0]!.accent,
    border:
      pick("panel.border", "sideBar.border", "editorGroup.border") ?? presets[scheme][0]!.border,
  });
  if (!parsed.success) throw new Error("Use a theme name of 1 to 64 characters.");
  const terminal = editorKeys.map((key) => pick(key) ?? null);
  return {
    ...parsed.data,
    ...(selection && { selection }),
    ...(terminal.some(Boolean) && { terminal }),
  };
}
