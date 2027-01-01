import { colourThemeSchema } from "@whaleshark/protocol";
import {
  luminance,
  presets,
  syntaxKinds,
  terminalNames,
  type ColourTheme,
  type Syntax,
  type SyntaxKind,
} from "./colours";

const editorKeys = terminalNames.map(
  (name) => "terminal.ansi" + name[0]!.toUpperCase() + name.slice(1),
);

const scopes: Record<SyntaxKind, string[]> = {
  keyword: ["keyword", "storage"],
  function: ["entity.name.function", "support.function"],
  string: ["string"],
  type: ["entity.name.type", "entity.name.class", "support.type", "support.class"],
  number: ["constant.numeric"],
  comment: ["comment"],
};

function editorRules(syntax: Syntax) {
  return syntaxKinds.flatMap((kind) => {
    const foreground = syntax[kind];
    const italic = kind === "comment" ? syntax.italicComments : undefined;
    if (!foreground && italic === undefined) return [];
    const fontStyle = italic === undefined ? undefined : italic ? "italic" : "";
    return [{ scope: scopes[kind], settings: { foreground, fontStyle } }];
  });
}

export function exportTheme({ terminal, selection, syntax, ...theme }: ColourTheme) {
  const base = colourThemeSchema.parse(theme);
  if (!terminal && !syntax) return JSON.stringify({ ...base, selection }, null, 2);
  return JSON.stringify(
    {
      name: base.name,
      appearance: base.scheme,
      selection,
      colors: {
        "editor.background": base.surface,
        "editor.foreground": base.text,
        "sideBar.background": base.background,
        focusBorder: base.accent,
        "panel.border": base.border,
        ...Object.fromEntries(editorKeys.map((key, i) => [key, terminal?.[i] ?? undefined])),
      },
      tokenColors: syntax && editorRules(syntax),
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

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function scopeKinds(scope: unknown) {
  const names: unknown[] = Array.isArray(scope) ? scope : [scope];
  const kinds = new Set<SyntaxKind>();
  for (const name of names) {
    if (typeof name !== "string") continue;
    for (const part of name.split(",")) {
      const selector = part.trim();
      if (!/^[\w+-]+(?:\.[\w+-]+)*$/.test(selector)) continue;
      const kind = syntaxKinds.find((key) =>
        scopes[key].some((family) => selector === family || selector.startsWith(family + ".")),
      );
      if (kind) kinds.add(kind);
    }
  }
  return kinds;
}

function readRules(rules: unknown) {
  if (!Array.isArray(rules)) return;
  const syntax: Syntax = {};
  for (const rule of rules as unknown[]) {
    if (!isObject(rule) || !isObject(rule.settings)) continue;
    const foreground = opaque(rule.settings.foreground);
    const style = rule.settings.fontStyle;
    for (const kind of scopeKinds(rule.scope)) {
      if (foreground) syntax[kind] = foreground;
      if (kind === "comment" && typeof style === "string")
        syntax.italicComments = style.split(/\s+/).includes("italic");
    }
  }
  if (Object.keys(syntax).length) return syntax;
}

export function importTheme(source: string): ColourTheme {
  if (!source.trim()) throw new Error("The theme is empty. Choose a file or paste theme JSON.");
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
  const colours = isObject(value) && isObject(value.colors) ? value.colors : undefined;
  const editor =
    colours &&
    "editor.background" in colours &&
    ("editor.foreground" in colours || "foreground" in colours);
  if (!editor && isObject(value) && "version" in value && value.version !== 1)
    throw new Error("Unsupported theme version. Use version 1.");
  if (!isObject(value) || !colours)
    throw new Error("Choose a theme with a name, a light or dark scheme and five hex colours.");
  const pick = (...keys: string[]) => keys.map((key) => opaque(colours[key])).find(Boolean);
  const versioned = !editor && value.version === 1;
  const appearance = value.appearance;
  if ((versioned || appearance !== undefined) && appearance !== "light" && appearance !== "dark")
    throw new Error("Use a light or dark appearance.");
  const surface = versioned ? pick("surface") : pick("editor.background");
  const text = pick(versioned ? "text" : "editor.foreground", "foreground");
  const background = versioned
    ? pick("background")
    : pick("sideBar.background", "activityBar.background");
  const accent = versioned
    ? pick("accent")
    : pick("focusBorder", "textLink.foreground", "button.background");
  const border = versioned
    ? pick("border")
    : pick("panel.border", "sideBar.border", "editorGroup.border");
  if (versioned && (!surface || !text || !background || !accent || !border))
    throw new Error("Use solid hex colours for background, surface, text, accent and border.");
  if (!surface || !text)
    throw new Error("The editor needs solid hex colours for its background and text.");
  const scheme =
    appearance === "light" || appearance === "dark"
      ? appearance
      : luminance(surface) < 0.18
        ? "dark"
        : "light";
  const parsed = colourThemeSchema.safeParse({
    name: versioned || "name" in value ? value.name : "Imported",
    scheme,
    surface,
    text,
    background: background ?? surface,
    accent: accent ?? presets[scheme][0]!.accent,
    border: border ?? presets[scheme][0]!.border,
  });
  if (!parsed.success) throw new Error("Use a theme name of 1 to 64 characters.");
  const theme: ColourTheme = selection ? { ...parsed.data, selection } : parsed.data;
  if (versioned) return theme;
  const terminal = editorKeys.map((key) => pick(key) ?? null);
  if (terminal.some(Boolean)) theme.terminal = terminal;
  const syntax = readRules(value.tokenColors);
  if (syntax) theme.syntax = syntax;
  return theme;
}
