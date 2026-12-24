import { readFileSync } from "node:fs";
import { describe, expect, test } from "vite-plus/test";

const stylesheet = readFileSync(new URL("./tokens.css", import.meta.url), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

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

describe("tokens", () => {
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

const colour = (name: string, mode: "light" | "dark") => hexChannels(token(name, mode));

function luminance(colour: Rgb) {
  const [r, g, b] = colour.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(foreground: Rgb, background: Rgb) {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (lighter! + 0.05) / (darker! + 0.05);
}

const surfaces = [
  "--bg-window",
  "--bg-window-hover",
  "--bg-sheet",
  "--bg-fill",
  "--bg-fill-strong",
  "--bg-float",
];
const restingSurfaces = ["--bg-window", "--bg-sheet", "--bg-fill", "--bg-float"];
const syntax = ["--syn-kw", "--syn-fn", "--syn-str", "--syn-type", "--syn-num"];
const pairs: Array<readonly [foreground: string, background: string]> = [
  ...["--text-primary", "--text-muted", "--text-subtle"].flatMap((text) =>
    [...surfaces, "--user-msg-bg", "--status-appr-badge-bg"].map(
      (surface) => [text, surface] as const,
    ),
  ),
  ...[...restingSurfaces, "--accent-soft"].map((surface) => ["--accent", surface] as const),
  ...[...restingSurfaces, "--status-appr-badge-bg"].map(
    (surface) => ["--status-appr-badge-fg", surface] as const,
  ),
  ...["--status-working", "--status-done", "--status-error"].flatMap((status) =>
    restingSurfaces.map((surface) => [status, surface] as const),
  ),
  ["--diff-hunk-fg", "--diff-hunk-bg"],
  ["--text-primary", "--diff-add-word"],
  ["--text-primary", "--diff-del-word"],
  ...["--diff-add-fg", "--diff-del-fg", ...syntax, "--text-primary", "--text-muted"].flatMap(
    (text) => ["--diff-add-bg", "--diff-del-bg"].map((line) => [text, line] as const),
  ),
  ...syntax.flatMap((text) =>
    ["--bg-sheet", "--bg-fill", "--bg-float"].map((surface) => [text, surface] as const),
  ),
  ...["--accent-soft", "--diff-add-bg", "--diff-del-bg", "--diff-hunk-bg"].map(
    (background) => ["--text-subtle", background] as const,
  ),
  ...["--accent", "--accent-hover", "--status-error"].map((fill) => ["--accent-fg", fill] as const),
];

/** Icons, such as a row's state icon and unread dot, need 3:1 on the surfaces rows sit on. */
const iconPairs = ["--accent", "--status-working", "--status-done", "--status-error"].flatMap(
  (icon) => ["--bg-window-hover", "--bg-fill-strong"].map((surface) => [icon, surface] as const),
);

/** The switch's thumb against its track, off and on, needs 3:1 like an icon. */
const thumbPairs = [["--text-muted", "--border-strong"]] as const;

const projectTiles = Array.from({ length: 12 }, (_, index) => `--project-${index + 1}`);

describe("contrast", () => {
  test("primary, muted and subtle text read as three levels in both modes", () => {
    const levels = ["--text-primary", "--text-muted", "--text-subtle"];
    const light = levels.map((name) => luminance(colour(name, "light")));
    const dark = levels.map((name) => luminance(colour(name, "dark")));
    expect(light).toEqual([...light].sort((a, b) => a - b));
    expect(dark).toEqual([...dark].sort((a, b) => b - a));
    expect(new Set(light).size).toBe(3);
    expect(new Set(dark).size).toBe(3);
  });

  describe.each(["light", "dark"] as const)("in %s", (mode) => {
    const below = (least: number, shown: ReadonlyArray<readonly [string, string]>) =>
      shown.flatMap(([foreground, background]) => {
        const ratio = contrast(colour(foreground, mode), colour(background, mode));
        return ratio < least ? [`${foreground} on ${background} is ${ratio.toFixed(2)}:1`] : [];
      });

    test("every text reads at 4.5:1 on each surface it stands on", () => {
      const letters = projectTiles.map((tile) => ["--project-fg", tile] as const);
      expect(below(4.5, [...pairs, ...letters])).toEqual([]);
    });

    test("icons, switch thumbs and project tiles stand out at 3:1", () => {
      const tiles = projectTiles.flatMap((tile) =>
        [...restingSurfaces, "--bg-window-hover"].map((ground) => [tile, ground] as const),
      );
      expect(below(3, [...iconPairs, ...thumbPairs, ...tiles])).toEqual([]);
    });
  });
});
