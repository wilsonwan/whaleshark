import type { ColourTheme as SavedTheme, SavedSettingValue } from "@whaleshark/protocol";
import css from "./tokens.css?raw";

const syntaxTokens = {
  keyword: "--syn-kw",
  function: "--syn-fn",
  string: "--syn-str",
  type: "--syn-type",
  number: "--syn-num",
  comment: "--syn-comment",
} as const;
export type SyntaxKind = keyof typeof syntaxTokens;
export const syntaxKinds = Object.keys(syntaxTokens) as SyntaxKind[];
export type Syntax = Partial<Record<SyntaxKind, string>> & { italicComments?: boolean };
export type ColourTheme = SavedTheme & {
  terminal?: (string | null)[];
  selection?: string;
  syntax?: Syntax;
};
export type ChangeColours = SavedSettingValue<"changes.colours">;
type Scheme = ColourTheme["scheme"];
type Themes = Record<Scheme, string> & { own: Map<string, ColourTheme> };
export const fields = ["background", "surface", "text", "accent", "border"] as const;
type Tokens = Record<string, string>;

const originals: Record<Scheme, Tokens> = { light: {}, dark: {} };
for (const [, key, light, dark] of css.matchAll(/(--[\w-]+):\s*light-dark\((#\w+),\s*(#\w+)\)/g)) {
  originals.light[key!] = light!;
  originals.dark[key!] = dark!;
}

function builtIns(scheme: Scheme) {
  const base = originals[scheme];
  const themes: ColourTheme[] = [
    {
      name: "Original",
      scheme,
      background: base["--bg-window"]!,
      surface: base["--bg-sheet"]!,
      text: base["--text-primary"]!,
      accent: base["--accent"]!,
      border: base["--border-subtle"]!,
    },
  ];
  for (const [light, dark] of [
    ["Paper", "Black"],
    ["Mist", "Midnight"],
    ["Meadow", "Ember"],
  ] as const) {
    const prefix = "--" + light.toLowerCase() + "-" + dark.toLowerCase() + "-";
    themes.push({
      name: scheme === "light" ? light : dark,
      scheme,
      background: base[prefix + "background"]!,
      surface: base[prefix + "surface"]!,
      text: base[prefix + "text"]!,
      accent: base[prefix + "accent"]!,
      border: base[prefix + "border"]!,
    });
  }
  return themes;
}

export const presets = { light: builtIns("light"), dark: builtIns("dark") };

export function chosen(themes: Themes, scheme: Scheme) {
  const id = themes[scheme];
  const custom = themes.own.get(id);
  return custom?.scheme === scheme
    ? custom
    : (presets[scheme].find((item) => item.name === id) ?? presets[scheme][0]!);
}

const channels = (hex: string) =>
  [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16));
export function luminance(hex: string) {
  const [r, g, b] = channels(hex).map((value) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function mix(from: string, to: string, amount: number) {
  const end = channels(to);
  return (
    "#" +
    channels(from)
      .map((start, i) =>
        Math.round(start + (end[i]! - start) * amount)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}

export function simpleBackground(theme: ColourTheme, background: string): ColourTheme {
  const base = presets[theme.scheme][0]!;
  return {
    ...theme,
    background,
    surface: mix(background, base.surface, 0.6),
    text: base.text,
    border: mix(background, base.text, 0.18),
  };
}

function readable(value: string, towards: string, ground: number, minimum = 4.5) {
  const passes = (hex: string) => {
    const level = luminance(hex);
    return towards === black
      ? (ground + 0.05) / (level + 0.05) >= minimum
      : (level + 0.05) / (ground + 0.05) >= minimum;
  };
  return adjust(value, towards, passes);
}

function adjust(value: string, towards: string, passes: (hex: string) => boolean) {
  if (passes(value)) return value;
  let low = 0,
    high = 1;
  for (let i = 0; i < 16; i++) {
    const mid = (low + high) / 2;
    if (passes(mix(value, towards, mid))) high = mid;
    else low = mid;
  }
  return mix(value, towards, high);
}

/** The least contrast of a mark with its ground, from WCAG 2.2, 1.4.11. */
const markContrast = 3;

const black = originals.dark["--paper-black-background"]!;
const white = originals.light["--bg-sheet"]!;

const ansi = Object.keys(originals.light).filter((key) => key.startsWith("--ansi-"));
export const terminalNames = ansi.map((key) =>
  key.slice(7).replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase()),
);

function terminalInk(value: string, background: string) {
  const level = luminance(background);
  const ink = level >= 0.175 ? black : white;
  const other = luminance(value);
  if ((Math.max(level, other) + 0.05) / (Math.min(level, other) + 0.05) >= 4.5) return value;
  return readable(value, ink, level);
}

export function terminalColours(theme: ColourTheme, background?: string) {
  return Object.fromEntries(
    ansi.map((key, index) => {
      const value = theme.terminal?.[index] ?? mix(originals[theme.scheme][key]!, theme.text, 0.08);
      return [terminalNames[index]!, background ? terminalInk(value, background) : value];
    }),
  );
}

/** What the tokens of added and removed lines are when they do not have their own values. */
function changeTokens(scheme: Scheme, colours: ChangeColours): Tokens {
  if (colours === "red-green") return {};
  return Object.fromEntries(
    ["bg", "fg", "word"].flatMap((part) => [
      [`--diff-add-${part}`, originals[scheme][`--diff-blue-${part}`]!],
      [`--diff-del-${part}`, originals[scheme][`--diff-orange-${part}`]!],
    ]),
  );
}

export function derive(theme: ColourTheme, colours: ChangeColours = "red-green") {
  const { scheme, border } = theme;
  const changes = changeTokens(scheme, colours);
  const base = { ...originals[scheme], ...changes };
  for (const kind of syntaxKinds) {
    const value = theme.syntax?.[kind];
    if (value) base[syntaxTokens[kind]] = value;
  }
  const dark = scheme === "dark";
  const ink = dark ? white : black;
  const paper = dark ? black : white;
  const states = ["--status-appr-badge-fg", "--status-working", "--status-done", "--status-error"];
  const worst = (values: string[]) => (dark ? Math.max : Math.min)(...values.map(luminance));
  const faintestState = worst(states.map((key) => mix(ink, base[key]!, 0.25)));
  const ground = (value: string) => readable(value, paper, faintestState);
  const windowHover = (background: string) => ground(mix(background, ink, 0.07));
  const reserveHighlight = (value: string) => readable(value, paper, faintestState, 4.5 * 1.2);
  const fill = (surface: string) => ground(mix(surface, ink, 0.045));
  const strong = (surface: string) => ground(mix(surface, ink, 0.09));
  const controlLimit = (surface: string, text: string, sidebar: string) => {
    const normal = fill(surface);
    const controls = dark
      ? [normal, strong(surface), mix(normal, text, 0.08), mix(sidebar, text, 0.08)]
      : [normal, strong(surface), surface];
    return worst(controls.map((control) => mix(control, text, dark ? 0.12 : 0.07)));
  };
  const controlsReadable = (surface: string, text: string, sidebar: string) => {
    const level = controlLimit(surface, text, sidebar);
    const foreground = luminance(text);
    return dark
      ? (foreground + 0.05) / (level + 0.05) >= 4.5
      : (level + 0.05) / (foreground + 0.05) >= 4.5;
  };
  const surface = adjust(reserveHighlight(theme.surface), paper, (value) =>
    controlsReadable(value, ink, paper),
  );
  const background = adjust(reserveHighlight(theme.background), paper, (value) =>
    controlsReadable(surface, ink, windowHover(value)),
  );
  const sidebar = windowHover(background);
  function selectionColour() {
    if (!theme.selection) return ground(readable(sidebar, ink, luminance(sidebar), 1.08));
    const requested = ground(theme.selection);
    const windowLevel = luminance(background);
    const level = luminance(requested);
    const contrast = (Math.max(windowLevel, level) + 0.05) / (Math.min(windowLevel, level) + 0.05);
    return contrast >= 1.15 ? requested : ground(readable(requested, ink, windowLevel, 1.15));
  }
  const selection = selectionColour();
  const fills: Tokens = {
    "--bg-window": background,
    "--bg-sheet": surface,
    "--bg-float": surface,
    "--bg-window-hover": sidebar,
    "--bg-window-chosen": selection,
    "--bg-fill": fill(surface),
    "--bg-fill-strong": strong(surface),
  };
  const limit = worst([
    ...Object.values(fills),
    ...["--diff-add-bg", "--diff-del-bg", "--diff-hunk-bg", "--status-appr-badge-bg"].map(
      (key) => base[key]!,
    ),
  ]);
  const foreground = (value: string) => readable(value, ink, limit);
  const primary = readable(
    theme.text,
    ink,
    (dark ? Math.max : Math.min)(
      limit,
      worst([base["--diff-add-word"]!, base["--diff-del-word"]!]),
    ),
  );
  const text = adjust(primary, ink, (value) => controlsReadable(surface, value, sidebar));
  const accent = foreground(theme.accent);
  const tint = (amount: number, colour = accent) =>
    readable(mix(surface, colour, amount), paper, limit, 1);
  const textLimit = (dark ? Math.max : Math.min)(limit, controlLimit(surface, text, sidebar));
  const secondary = (amount: number) => readable(mix(text, surface, amount), ink, textLimit);
  const muted = secondary(0.32);
  const tokens: Tokens = {
    ...changes,
    "--accent-soft": tint(0.1),
    "--user-msg-bg": tint(0.15),
    ...fills,
    "--bar-track": fills["--bg-fill-strong"]!,
    "--border-subtle": border,
    "--border-strong": readable(mix(border, ink, 0.15), paper, luminance(muted), 3),
    "--text-primary": text,
    "--text-muted": muted,
    "--text-subtle": secondary(0.44),
    "--accent": accent,
    "--accent-fg": paper,
    "--accent-hover": mix(accent, ink, 0.16),
    "--accent-border": mix(surface, accent, 0.36),
  };
  for (const [key, value] of Object.entries(base)) {
    if (
      /^--(github-|ultracode-|syn-|status-(working|done|error|appr-badge-fg)|highlight-icon|diff-(add|del|hunk)-fg)/.test(
        key,
      )
    )
      tokens[key] = foreground(value);
    if (/^--(chart-|time-|usage-|look-\w+$)/.test(key))
      tokens[key] = readable(value, ink, limit, 3);
    if (/^--look-\w+-soft$/.test(key)) tokens[key] = tint(0.15, base[key.slice(0, -5)]);
  }
  const adjusted = { ...theme, background, surface, text, accent };
  if (theme.selection) adjusted.selection = selection;
  const syntaxAdjusted = syntaxKinds.some((kind) => {
    const value = theme.syntax?.[kind];
    return value !== undefined && value !== tokens[syntaxTokens[kind]];
  });
  const changed =
    adjusted.selection !== theme.selection || fields.some((key) => adjusted[key] !== theme[key]);
  return { tokens, adjusted, syntaxAdjusted, changed };
}

const grounds = [
  "--bg-window",
  "--bg-sheet",
  "--bg-float",
  "--bg-window-hover",
  "--bg-window-chosen",
  "--bg-fill",
  "--bg-fill-strong",
  "--bar-track",
  "--accent-soft",
];
const groundLevels = new Map<string, number>();

/** How light the ground is that a mark stands out from least, in one theme. */
function groundLevel(theme: ColourTheme) {
  const { scheme, background, surface, text, accent, border } = theme;
  const key = JSON.stringify([scheme, background, surface, text, accent, border, theme.selection]);
  let level = groundLevels.get(key);
  if (level === undefined) {
    const tokens = theme === presets[scheme][0] ? originals[scheme] : derive(theme).tokens;
    const levels = grounds.map((token) => luminance(tokens[token]!));
    level = scheme === "dark" ? Math.max(...levels) : Math.min(...levels);
    if (groundLevels.size >= 16) groundLevels.clear();
    groundLevels.set(key, level);
  }
  return level;
}

/**
 * A colour a person chose, as a mark in it is drawn: made darker in the light theme and lighter in
 * the dark one, only as far as it takes to stand out from every ground.
 */
export function markColour(value: string, themes: Themes) {
  const drawn = (scheme: Scheme) =>
    readable(
      value,
      scheme === "dark" ? white : black,
      groundLevel(chosen(themes, scheme)),
      markContrast,
    );
  return `light-dark(${drawn("light")}, ${drawn("dark")})`;
}

export function applyColours(
  root: HTMLElement,
  themes: Themes,
  colours: ChangeColours = "red-green",
) {
  const values = (scheme: Scheme) => {
    const theme = chosen(themes, scheme);
    const style = "--comment-" + scheme;
    if (theme.syntax?.italicComments) root.style.setProperty(style, "italic");
    else root.style.removeProperty(style);
    return theme === presets[scheme][0]
      ? changeTokens(scheme, colours)
      : derive(theme, colours).tokens;
  };
  const light: Tokens = values("light"),
    dark: Tokens = values("dark");
  for (const key of Object.keys(originals.light)) {
    if (light[key] || dark[key])
      root.style.setProperty(
        key,
        `light-dark(${light[key] ?? originals.light[key]}, ${dark[key] ?? originals.dark[key]})`,
      );
    else root.style.removeProperty(key);
  }
}
