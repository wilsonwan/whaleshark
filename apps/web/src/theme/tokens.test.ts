import { missionColors, savedSettings, type ColourTheme } from "@whaleshark/protocol";
import { providers } from "../usage";
import { derive, presets, terminalColours, type ChangeColours } from "./colours";
import { importTheme } from "./theme-file";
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
  "--bg-window-chosen",
  "--bg-sheet",
  "--bg-fill",
  "--bg-fill-strong",
  "--bg-float",
];
const restingSurfaces = ["--bg-window", "--bg-sheet", "--bg-fill", "--bg-float"];
const looks = missionColors.map((colour) => `--look-${colour}`);
const syntax = ["--syn-kw", "--syn-fn", "--syn-str", "--syn-type", "--syn-num", "--syn-comment"];
const ultracode = Array.from({ length: 6 }, (_, i) => `--ultracode-${i + 1}`);
const pairs: Array<readonly [foreground: string, background: string]> = [
  ...["--text-primary", "--text-muted", "--text-subtle"].flatMap((text) =>
    [
      ...surfaces,
      "--user-msg-bg",
      "--status-appr-badge-bg",
      ...looks.map((look) => `${look}-soft`),
    ].map((surface) => [text, surface] as const),
  ),
  ...[...restingSurfaces, "--accent-soft"].map((surface) => ["--accent", surface] as const),
  ...[...restingSurfaces, "--status-appr-badge-bg"].map(
    (surface) => ["--status-appr-badge-fg", surface] as const,
  ),
  ...["--status-working", "--status-done", "--status-error"].flatMap((status) =>
    restingSurfaces.map((surface) => [status, surface] as const),
  ),
  ["--status-working", "--working-soft"],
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
const iconPairs = [
  ...["--accent", "--status-working", "--status-done", "--status-error"].flatMap((icon) =>
    ["--bg-window-hover", "--bg-fill-strong"].map((surface) => [icon, surface] as const),
  ),
  ...looks.flatMap((look) =>
    [...surfaces, `${look}-soft`].map((ground) => [look, ground] as const),
  ),
];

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

    test("the New badge keeps the original soft background", () => {
      expect(token("--working-soft", mode)).toBe(token("--accent-soft", mode));
    });

    test("every text reads at 4.5:1 on each surface it stands on", () => {
      const letters = projectTiles.map((tile) => ["--project-fg", tile] as const);
      expect(below(4.5, [...pairs, ...letters])).toEqual([]);
    });

    test("so does every text on and of a change in blue and orange", () => {
      const other = (name: string) =>
        name.replace("--diff-add-", "--diff-blue-").replace("--diff-del-", "--diff-orange-");
      const shown = [
        ...pairs,
        ...["--diff-add-fg", "--diff-del-fg"].flatMap((text) =>
          restingSurfaces.map((surface) => [text, surface] as const),
        ),
      ].map(([text, ground]) => [other(text), other(ground)] as const);
      expect(below(4.5, shown)).toEqual([]);
    });

    test("icons, switch thumbs and project tiles stand out at 3:1", () => {
      const tiles = projectTiles.flatMap((tile) =>
        [...restingSurfaces, "--bg-window-hover"].map((ground) => [tile, ground] as const),
      );
      expect(below(3, [...iconPairs, ...thumbPairs, ...tiles])).toEqual([]);
    });
  });
});

const derivedPairs = [
  ...pairs,
  ...["--github-open", "--github-closed", "--github-merged"].flatMap((status) =>
    restingSurfaces.map((surface) => [status, surface] as const),
  ),
  ...ultracode.flatMap((text) =>
    ["--bg-float", "--bg-fill-strong", "--accent-soft"].map((surface) => [text, surface] as const),
  ),
];

const chosenColours = savedSettings["changes.colours"].values;

describe.each(["light", "dark"] as const)("derived %s themes", (scheme) => {
  const check = (theme: ColourTheme) => {
    for (const colours of chosenColours) checkWith(theme, colours);
  };
  const checkWith = (theme: ColourTheme, colours: ChangeColours) => {
    const { tokens, adjusted } = derive(theme, colours);
    expect(derive(adjusted).changed).toBe(false);
    const read = (name: string) => hexChannels(tokens[name] ?? token(name, scheme));
    expect(contrast(read("--bg-window"), read("--bg-window-hover"))).toBeGreaterThanOrEqual(1.08);
    expect(contrast(read("--bg-window"), read("--bg-window-chosen"))).toBeGreaterThanOrEqual(1.15);
    const failures = derivedPairs.filter(([fg, bg]) => contrast(read(fg), read(bg)) < 4.5);
    expect(failures, theme.name).toEqual([]);
    const text = read("--text-primary");
    const mixText = (base: Rgb, amount: number): Rgb => {
      const channel = (i: number) =>
        Math.round((base[i]! * (1 - amount) + text[i]! * amount) * 255) / 255;
      return [channel(0), channel(1), channel(2)];
    };
    const fill = read("--bg-fill");
    const controls = [
      fill,
      read("--bg-fill-strong"),
      ...(scheme === "dark"
        ? [fill, read("--bg-window-hover")].map((base) => mixText(base, 0.08))
        : [read("--bg-sheet")]),
    ];
    for (const control of controls) {
      for (const key of ["--text-primary", "--text-muted", "--text-subtle"]) {
        expect(contrast(read(key), control)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(read(key), mixText(control, 0.07))).toBeGreaterThanOrEqual(4.5);
        if (scheme === "dark")
          expect(contrast(read(key), mixText(control, 0.12))).toBeGreaterThanOrEqual(4.5);
      }
    }
    for (const [fg, bg] of [...thumbPairs, ...iconPairs])
      expect(contrast(read(fg), read(bg))).toBeGreaterThanOrEqual(3);
  };
  test("usage bars stay visible when the border matches the Codex fill", () => {
    const theme = { ...presets[scheme][1]!, border: token("--usage-codex", scheme) };
    const { tokens } = derive(theme);
    const track = hexChannels(tokens["--bar-track"]!);
    const agents = [...providers.keys()].map((id) => "--usage-" + id);
    for (const key of [...agents, "--text-muted"])
      expect(contrast(hexChannels(tokens[key]!), track), key).toBeGreaterThanOrEqual(3);
  });
  test("each built-in keeps text, code, diffs and all four states readable", () => {
    expect(presets[scheme]).toHaveLength(4);
    for (const theme of presets[scheme].slice(1)) check(theme);
  });
  test("imported code colours are readable without recolouring muted text or word fills", () => {
    const original = presets[scheme][1]!;
    const faint = original.surface;
    const theme = {
      ...original,
      syntax: {
        keyword: faint,
        function: faint,
        type: faint,
        string: faint,
        number: faint,
        comment: faint,
      },
    };
    check(theme);
    for (const pair of chosenColours) {
      const before = derive(original, pair).tokens;
      const { tokens, adjusted, syntaxAdjusted } = derive(theme, pair);
      expect(syntaxAdjusted).toBe(true);
      expect(adjusted.syntax).toEqual(theme.syntax);
      for (const name of syntax) expect(tokens[name]).not.toBe(faint);
      for (const name of ["--text-muted", "--diff-add-word", "--diff-del-word"])
        expect(tokens[name]).toEqual(before[name]);
    }
  });
  test("the sidebar selection stands out when the editor supplies both backgrounds", () => {
    const theme = importTheme(
      JSON.stringify({
        colors: {
          "editor.background": scheme === "light" ? "#aaaaaa" : "#222222",
          "editor.foreground": "#777777",
        },
      }),
    );
    expect(theme.scheme).toBe(scheme);
    check(theme);
  });
  test("hovered and selected controls stay readable on grey", () => {
    check({ ...presets[scheme][0]!, background: "#777777", surface: "#000000", text: "#ffffff" });
    check({ ...presets[scheme][0]!, background: "#000000", surface: "#444444", text: "#ffffff" });
    check({ ...presets[scheme][0]!, surface: "#aaaaaa", text: "#444444" });
    check({ ...presets[scheme][0]!, surface: "#444444", text: "#aaaaaa" });
  });
  test("a highlighted menu item stays distinct on an adjusted surface", () => {
    const { tokens } = derive({ ...presets[scheme][0]!, surface: "#777777" });
    expect(
      contrast(hexChannels(tokens["--bg-float"]!), hexChannels(tokens["--bg-fill-strong"]!)),
    ).toBeGreaterThanOrEqual(1.15);
  });
  test("linked pull request states and Ultracode stay readable on grey", () => {
    check({ ...presets[scheme][0]!, background: "#aaaaaa", surface: "#aaaaaa", accent: "#000000" });
  });
  test("sidebar selections stand out without changing the window or hiding text", () => {
    for (const theme of presets[scheme]) {
      const normal = derive(theme).tokens["--bg-window"]!;
      for (const selection of [normal, "#000000", "#ffffff", "#ff00ff", "#109a42"]) {
        const { tokens, adjusted } = derive({ ...theme, selection });
        expect(tokens["--bg-window"]).toBe(normal);
        const chosen = hexChannels(tokens["--bg-window-chosen"]!);
        expect(contrast(chosen, hexChannels(normal))).toBeGreaterThanOrEqual(1.15);
        for (const key of ["--text-primary", "--text-muted", "--text-subtle", "--accent"])
          expect(contrast(chosen, hexChannels(tokens[key]!))).toBeGreaterThanOrEqual(4.5);
        expect(adjusted.selection).toBe(tokens["--bg-window-chosen"]);
        expect(derive(adjusted).changed).toBe(false);
      }
    }
  });

  test("five arbitrary colours work even when the two grounds are opposites", () => {
    let seed = 123;
    const next = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return "#" + (seed >>> 8).toString(16).padStart(6, "0");
    };
    for (let i = 0; i < 48; i++) {
      check({
        scheme,
        name: String(i),
        background: i ? next() : "#000000",
        surface: i ? next() : "#ffffff",
        text: next(),
        accent: next(),
        border: next(),
      });
    }
  });
});

test("without a choice every theme keeps its red and green", () => {
  const shown = [...presets.light, ...presets.dark].flatMap((theme, index) => {
    const { tokens } = derive(theme);
    expect(derive(theme, "red-green")).toEqual(derive(theme));
    expect(Object.keys(tokens).filter((name) => /^--diff-.*-(bg|word)$/.test(name))).toEqual([]);
    return index % 4 ? [[theme.name, tokens["--diff-add-fg"], tokens["--diff-del-fg"]]] : [];
  });
  expect(shown).toEqual([
    ["Paper", "#14693d", "#ad2929"],
    ["Mist", "#13673c", "#aa2929"],
    ["Meadow", "#14683d", "#ab2929"],
    ["Black", "#6ee7a8", "#fca5a5"],
    ["Midnight", "#6ee7a8", "#fca5a5"],
    ["Ember", "#6ee7a8", "#fca5a5"],
  ]);
});

test("terminal palettes keep the sixteen names in order and blue independent of the accent", () => {
  for (const builtIns of Object.values(presets)) {
    for (const theme of [...builtIns, { ...builtIns[0]!, surface: "#777777", accent: "#ff0000" }]) {
      const applied = theme === builtIns[0] ? theme : derive(theme).adjusted;
      const palette = terminalColours(applied);
      expect(Object.keys(palette)).toEqual([
        "black",
        "red",
        "green",
        "yellow",
        "blue",
        "magenta",
        "cyan",
        "white",
        "brightBlack",
        "brightRed",
        "brightGreen",
        "brightYellow",
        "brightBlue",
        "brightMagenta",
        "brightCyan",
        "brightWhite",
      ]);
      const [red, green, blue] = hexChannels(palette.blue!);
      expect(blue).toBeGreaterThan(Math.max(red, green));
    }
  }
});

test("each imported colour reaches its own code token", () => {
  const theme = {
    ...presets.dark[1]!,
    syntax: {
      keyword: "#faacde",
      function: "#91edca",
      string: "#cbadfa",
      type: "#fcdeac",
      number: "#febacd",
      comment: "#bae9fe",
    },
  };
  for (const pair of chosenColours) {
    const { tokens } = derive(theme, pair);
    expect(tokens).toMatchObject({
      "--syn-kw": "#faacde",
      "--syn-fn": "#91edca",
      "--syn-str": "#cbadfa",
      "--syn-type": "#fcdeac",
      "--syn-num": "#febacd",
      "--syn-comment": "#bae9fe",
    });
  }
});
