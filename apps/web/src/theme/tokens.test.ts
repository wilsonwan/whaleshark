import { readFileSync } from "node:fs";
import { describe, expect, test } from "vite-plus/test";
import { projectColours } from "../projects/tile";

const stylesheet = readFileSync(new URL("./tokens.css", import.meta.url), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

const colourTokens: Record<string, readonly [light: string, dark: string]> = {
  "--github-open": ["#1a7f37", "#3fb950"],
  "--github-merged": ["#8250df", "#ab7df8"],
  "--github-closed": ["#cf222e", "#f85149"],
  "--ultracode-1": ["#ae421c", "#ed8355"],
  "--ultracode-2": ["#a53c91", "#d884ce"],
  "--ultracode-3": ["#6844bb", "#a28bf8"],
  "--ultracode-4": ["#00669d", "#53b4ee"],
  "--ultracode-5": ["#00704e", "#48bf94"],
  "--ultracode-6": ["#935d00", "#e5ac47"],
  "--composer-shadow-1": ["rgb(0 0 0 / 0.04)", "rgb(0 0 0 / 0.167)"],
  "--composer-shadow-2": ["rgb(0 0 0 / 0.053)", "rgb(0 0 0 / 0.187)"],
  "--usage-claudecode": ["#b84d23", "#ef895d"],
  "--usage-codex": ["#60646c", "#b7bdc6"],
  "--usage-antigravity": ["#2165bc", "#67aaff"],
  "--usage-grok": ["#08796d", "#47cbbb"],
  "--usage-copilot": ["#7947bb", "#b797fa"],
  "--usage-opencode": ["#986300", "#e8b74b"],
  "--usage-pi": ["#ad3965", "#ea84ac"],
  "--usage-input": ["#2f6fd6", "#6fa5f7"],
  "--usage-output": ["#7a4fd0", "#b093f5"],
  "--usage-cache-read": ["#1f8a5b", "#5fcf9a"],
  "--usage-cache-write": ["#b9770a", "#ecb44e"],
  "--chart-1": ["#1d5bd6", "#5b9bff"],
  "--chart-2": ["#94601d", "#d58856"],
  "--chart-3": ["#289581", "#7aeed3"],
  "--chart-4": ["#69366f", "#a0619e"],
  "--chart-5": ["#b48909", "#f8d354"],
  "--chart-6": ["#941333", "#cd3e67"],
  "--qr-light": ["#ffffff", "#ffffff"],
  "--qr-dark": ["#000000", "#000000"],
  "--project-1": ["#cb3530", "#cb3530"],
  "--project-2": ["#b25119", "#b25119"],
  "--project-3": ["#8e670b", "#8e670b"],
  "--project-4": ["#5c771d", "#5c771d"],
  "--project-5": ["#1f7d41", "#1f7d41"],
  "--project-6": ["#117b71", "#117b71"],
  "--project-7": ["#1472b4", "#1472b4"],
  "--project-8": ["#5163d6", "#5163d6"],
  "--project-9": ["#8653c7", "#8653c7"],
  "--project-10": ["#ab41ab", "#ab41ab"],
  "--project-11": ["#c82f6e", "#c82f6e"],
  "--project-12": ["#5d6f87", "#5d6f87"],
  "--project-fg": ["#ffffff", "#ffffff"],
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
  "--text-subtle": ["#636b79", "#848e9f"],
  "--accent": ["#1d5bd6", "#5b9bff"],
  "--accent-hover": ["#174bb4", "#78adff"],
  "--accent-fg": ["#ffffff", "#101216"],
  "--accent-soft": ["#ebf2ff", "#16243d"],
  "--accent-border": ["#bfd6ff", "#25406e"],
  "--btn-primary-bg": ["#1d5bd6", "#3b82f6"],
  "--btn-primary-fg": ["#ffffff", "#101216"],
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

type Rgb = readonly [r: number, g: number, b: number];

function hexChannels(hex: string): Rgb {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error(`${hex} is not a six-digit hex colour`);
  const [r, g, b] = [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255);
  return [r!, g!, b!];
}

const colourMix = /^color-mix\(in srgb,\s*var\((--[\w-]+)\)\s+([\d.]+)%,\s*var\((--[\w-]+)\)\)$/;

function colour(name: string, mode: "light" | "dark"): Rgb {
  const [value] = declarations(name);
  if (value?.startsWith("color-mix(")) {
    const mix = colourMix.exec(value);
    if (mix === null) throw new Error(`${name} is a color-mix() this test cannot read: ${value}`);
    const share = Number(mix[2]) / 100;
    const first = colour(mix[1]!, mode);
    const second = colour(mix[3]!, mode);
    const at = (index: 0 | 1 | 2) => first[index] * share + second[index] * (1 - share);
    return [at(0), at(1), at(2)];
  }
  return hexChannels(token(name, mode));
}

function luminance(colour: Rgb) {
  const [r, g, b] = colour.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(foreground: Rgb, background: Rgb) {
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
    ["--bg-canvas", "--bg-surface", "--bg-elevated"].map((surface) => [syntax, surface] as const),
  ),
  ...[
    "--bg-canvas",
    "--bg-surface",
    "--bg-surface-2",
    "--bg-elevated",
    "--bg-hover",
    "--bg-active",
    "--user-msg-bg",
    "--accent-soft",
    "--diff-add-bg",
    "--diff-del-bg",
    "--diff-hunk-bg",
  ].map((background) => ["--text-subtle", background] as const),
  ...["--accent", "--accent-hover", "--status-error"].map((fill) => ["--accent-fg", fill] as const),
  ["--btn-primary-fg", "--btn-primary-bg"],
  ["--btn-primary-fg", "--btn-primary-bg-hover"],
];

/** Icons, such as a row's state icon and unread dot, need 3:1 on the surfaces rows sit on. */
const iconPairs = ["--accent", "--status-working", "--status-done", "--status-error"].flatMap(
  (icon) =>
    ["--bg-surface", "--bg-surface-2", "--bg-hover", "--bg-active"].map(
      (surface) => [icon, surface] as const,
    ),
);

/** The switch's thumb against its track, off and on, needs 3:1 like an icon. */
const thumbPairs = [
  ["--text-muted", "--border-strong"],
  ["--accent-fg", "--accent"],
] as const;

const projectTiles = Array.from({ length: projectColours }, (_, index) => `--project-${index + 1}`);

describe("contrast", () => {
  test("WCAG contrast is computed correctly", () => {
    expect(contrast(hexChannels("#000000"), hexChannels("#ffffff"))).toBeCloseTo(21, 5);
    expect(contrast(hexChannels("#777777"), hexChannels("#ffffff"))).toBeCloseTo(4.48, 2);
  });

  test("the primary button's hover fill is mixed from its two tokens", () => {
    const expected = {
      light: [0.86 * 0x1d + 0.14 * 0x11, 0.86 * 0x5b + 0.14 * 0x13, 0.86 * 0xd6 + 0.14 * 0x18],
      dark: [0.86 * 0x3b + 0.14 * 0xec, 0.86 * 0x82 + 0.14 * 0xef, 0.86 * 0xf6 + 0.14 * 0xf4],
    };
    for (const mode of ["light", "dark"] as const) {
      const bytes = colour("--btn-primary-bg-hover", mode).map((channel) => channel * 255);
      bytes.forEach((byte, index) => expect(byte).toBeCloseTo(expected[mode][index]!, 6));
    }
  });

  test("primary, muted and subtle text read as three levels in both modes", () => {
    const levels = ["--text-primary", "--text-muted", "--text-subtle"];
    const light = levels.map((name) => luminance(colour(name, "light")));
    const dark = levels.map((name) => luminance(colour(name, "dark")));
    expect(light).toEqual([...light].sort((a, b) => a - b));
    expect(dark).toEqual([...dark].sort((a, b) => b - a));
    expect(new Set(light).size).toBe(3);
    expect(new Set(dark).size).toBe(3);
  });

  for (const mode of ["light", "dark"] as const) {
    test.each(pairs)(`${mode}: %s on %s is at least 4.5:1`, (foreground, background) => {
      expect(contrast(colour(foreground, mode), colour(background, mode))).toBeGreaterThanOrEqual(
        4.5,
      );
    });

    test.each(projectTiles)(`${mode}: the letter on %s reads, and the tile stands out`, (tile) => {
      const fill = colour(tile, mode);
      expect(contrast(colour("--project-fg", mode), fill)).toBeGreaterThanOrEqual(4.5);
      for (const ground of ["--bg-surface", "--bg-active", "--bg-hover", "--bg-canvas"])
        expect(contrast(fill, colour(ground, mode))).toBeGreaterThanOrEqual(3);
    });

    test.each(thumbPairs)(
      `${mode}: switch thumb %s on its track %s is at least 3:1`,
      (thumb, track) => {
        expect(contrast(colour(thumb, mode), colour(track, mode))).toBeGreaterThanOrEqual(3);
      },
    );

    test.each(iconPairs)(`${mode}: icon %s on %s is at least 3:1`, (foreground, background) => {
      expect(contrast(colour(foreground, mode), colour(background, mode))).toBeGreaterThanOrEqual(
        3,
      );
    });
  }
});
