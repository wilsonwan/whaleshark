import { readFileSync } from "node:fs";
import { describe, expect, test } from "vite-plus/test";

const stylesheet = readFileSync(new URL("./tokens.css", import.meta.url), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

/** Every token in the issue, with its light and its dark value. */
const colourTokens: Record<string, readonly [light: string, dark: string]> = {
  "--bg-canvas": ["#ffffff", "#101216"],
  "--bg-surface": ["#f5f6f8", "#16191f"],
  "--bg-surface-2": ["#edeff3", "#1d222b"],
  "--bg-elevated": ["#ffffff", "#151920"],
  "--bg-hover": ["#eceff4", "#1e242e"],
  "--bg-active": ["#ffffff", "#1c222d"],
  "--border-subtle": ["#e2e6ec", "#242a35"],
  "--border-strong": ["#cbd2dc", "#343d4c"],
  "--text-primary": ["#111318", "#eceff4"],
  "--text-muted": ["#5a6270", "#98a2b3"],
  "--text-subtle": ["#858e9d", "#677182"],
  "--accent": ["#1d5bd6", "#5b9bff"],
  "--accent-hover": ["#174bb4", "#78adff"],
  "--accent-fg": ["#ffffff", "#ffffff"],
  "--accent-soft": ["#ebf2ff", "#16243d"],
  "--accent-border": ["#bfd6ff", "#25406e"],
  "--btn-primary-bg": ["#1d5bd6", "#3b82f6"],
  "--btn-primary-fg": ["#ffffff", "#ffffff"],
  "--status-appr-bg": ["#fffaf0", "#1f1910"],
  "--status-appr-border": ["#e9c580", "#5c4318"],
  "--status-appr-badge-bg": ["#fef0d1", "#33250d"],
  "--status-appr-badge-fg": ["#9a5404", "#f6b84c"],
  "--status-working": ["#1d5bd6", "#6ea8ff"],
  "--status-done": ["#157f4b", "#4ade80"],
  "--status-error": ["#c93535", "#f87171"],
  "--diff-add-bg": ["#ecfbf2", "#11281d"],
  "--diff-add-fg": ["#146b3e", "#6ee7a8"],
  "--diff-del-bg": ["#fef0f0", "#2c1518"],
  "--diff-del-fg": ["#b42b2b", "#fca5a5"],
  "--diff-hunk-bg": ["#f3f6fb", "#161c28"],
  "--diff-hunk-fg": ["#5a6882", "#7e92b5"],
  "--user-msg-bg": ["#f2f4f8", "#1a1f28"],
  "--user-msg-border": ["#e1e5ed", "#29303d"],
  "--syn-kw": ["#7c3aed", "#c4b5fd"],
  "--syn-fn": ["#1d5bd6", "#7dd3fc"],
  "--syn-str": ["#0f766e", "#6ee7b7"],
  "--syn-type": ["#b45309", "#fcd34d"],
  "--syn-num": ["#be185d", "#f9a8d4"],
  "--shadow-float": ["0 12px 36px rgb(0 0 0 / 0.12)", "0 12px 36px rgb(0 0 0 / 0.5)"],
  "--backdrop": ["rgb(17 19 24 / 0.2)", "rgb(0 0 0 / 0.5)"],
};

const radii: Record<string, string> = {
  "--radius-sm": "3px",
  "--radius-md": "4px",
  "--radius-lg": "5px",
  "--radius-full": "9999px",
};

function declarations(name: string) {
  const escaped = name.replace(/[-]/g, "\\-");
  return [...stylesheet.matchAll(new RegExp(`(?:^|[\\s;{])${escaped}\\s*:\\s*([^;]+);`, "g"))].map(
    (match) => match[1]!.trim(),
  );
}

/** Splits the value at the commas that are not inside parentheses. */
function splitArguments(value: string) {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    if (char === "(") depth++;
    else if (char === ")") depth--;
    else if (char === "," && depth === 0) {
      parts.push(value.slice(start, index).trim());
      start = index + 1;
    }
  }
  parts.push(value.slice(start).trim());
  return parts;
}

/** Resolves a token's value in one mode by picking that side of its light-dark(). */
function resolve(value: string, mode: "light" | "dark"): string | undefined {
  const start = value.indexOf("light-dark(");
  if (start === -1) return undefined;
  let depth = 0;
  let end = start + "light-dark".length;
  for (; end < value.length; end++) {
    if (value[end] === "(") depth++;
    else if (value[end] === ")" && --depth === 0) break;
  }
  const args = splitArguments(value.slice(start + "light-dark(".length, end));
  if (args.length !== 2) return undefined;
  return value.slice(0, start) + args[mode === "light" ? 0 : 1] + value.slice(end + 1);
}

function token(name: string, mode: "light" | "dark") {
  const [value] = declarations(name);
  const resolved = value === undefined ? undefined : resolve(value, mode);
  if (resolved === undefined) throw new Error(`${name} has no ${mode} value`);
  return resolved;
}

const normalise = (value: string) => value.replace(/\s+/g, " ").trim().toLowerCase();

describe("tokens", () => {
  test.each(Object.entries(colourTokens))(
    "%s is defined once with its light and dark values",
    (name, [light, dark]) => {
      const found = declarations(name);
      expect(found, `${name} is missing`).toHaveLength(1);
      expect(normalise(token(name, "light"))).toBe(light);
      expect(normalise(token(name, "dark"))).toBe(dark);
    },
  );

  test.each(Object.entries(radii))("%s is %s", (name, value) => {
    expect(declarations(name)).toEqual([value]);
  });

  test("the root's color-scheme follows the mode", () => {
    expect(stylesheet).toMatch(/:root\s*\{[^}]*color-scheme:\s*light dark;/);
    expect(stylesheet).toMatch(/:root\[data-mode="light"\]\s*\{\s*color-scheme:\s*light;/);
    expect(stylesheet).toMatch(/:root\[data-mode="dark"\]\s*\{\s*color-scheme:\s*dark;/);
  });
});

function luminance(hex: string) {
  const channels = [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255);
  const [r, g, b] = channels.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(foreground: string, background: string) {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (lighter! + 0.05) / (darker! + 0.05);
}

const surfaces = ["--bg-canvas", "--bg-surface", "--bg-surface-2", "--bg-elevated", "--bg-hover"];
const pairs: Array<readonly [foreground: string, background: string]> = [
  ...["--text-primary", "--text-muted"].flatMap((text) =>
    surfaces.map((surface) => [text, surface] as const),
  ),
  ["--text-muted", "--bg-active"],
  ["--text-primary", "--user-msg-bg"],
  ["--text-primary", "--status-appr-bg"],
  ...["--bg-canvas", "--bg-surface", "--bg-elevated", "--accent-soft"].map(
    (surface) => ["--accent", surface] as const,
  ),
  ["--status-appr-badge-fg", "--status-appr-badge-bg"],
  ...["--status-working", "--status-done", "--status-error"].flatMap((status) =>
    ["--bg-canvas", "--bg-surface"].map((surface) => [status, surface] as const),
  ),
  ["--diff-hunk-fg", "--diff-hunk-bg"],
  // Diff lines: signs, highlighted code, plain text and comments on added and removed lines.
  ...[
    "--diff-add-fg",
    "--diff-del-fg",
    "--syn-kw",
    "--syn-fn",
    "--syn-str",
    "--syn-type",
    "--syn-num",
    "--text-primary",
    "--text-muted",
  ].flatMap((text) => ["--diff-add-bg", "--diff-del-bg"].map((line) => [text, line] as const)),
  ...["--syn-kw", "--syn-fn", "--syn-str", "--syn-type", "--syn-num"].flatMap((syntax) =>
    // Code blocks sit on --bg-surface, and a diff's context lines on --bg-elevated.
    ["--bg-canvas", "--bg-surface", "--bg-elevated"].map((surface) => [syntax, surface] as const),
  ),
];

/** Icons, such as a row's state icon and unread dot, need 3:1 on the surfaces rows sit on. */
const iconPairs = ["--accent", "--status-working", "--status-done", "--status-error"].flatMap(
  (icon) =>
    ["--bg-surface", "--bg-surface-2", "--bg-hover", "--bg-active"].map(
      (surface) => [icon, surface] as const,
    ),
);

describe("contrast", () => {
  test("WCAG contrast is computed correctly", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#777777", "#ffffff")).toBeCloseTo(4.48, 2);
  });

  for (const mode of ["light", "dark"] as const) {
    test.each(pairs)(`${mode}: %s on %s is at least 4.5:1`, (foreground, background) => {
      expect(contrast(token(foreground, mode), token(background, mode))).toBeGreaterThanOrEqual(
        4.5,
      );
    });

    test.each(iconPairs)(`${mode}: icon %s on %s is at least 3:1`, (foreground, background) => {
      expect(contrast(token(foreground, mode), token(background, mode))).toBeGreaterThanOrEqual(3);
    });
  }
});
