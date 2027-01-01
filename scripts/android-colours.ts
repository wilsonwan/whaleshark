import { fileURLToPath } from "node:url";
import { readBounded } from "./android-bounded-read.ts";
import { cssLimit } from "./android-tokens-convert.ts";
import { registerHooks } from "node:module";

const stylesheet = new URL("../apps/web/src/theme/tokens.css?raw", import.meta.url);
registerHooks({
  load(url, context, next) {
    if (url !== stylesheet.href) return next(url, context);
    const css = readBounded(fileURLToPath(stylesheet), cssLimit).toString();
    return {
      format: "module",
      shortCircuit: true,
      source: `export default ${JSON.stringify(css)}`,
    };
  },
});
const { presets, derive, fields, terminalColours } =
  await import("../apps/web/src/theme/colours.ts");

export function kotlinPresets() {
  const themes = Object.values(presets)
    .flat()
    .map((theme) => {
      const rgb = fields.map((field) => "0x" + theme[field].slice(1));
      return `    ColourTheme("${theme.name}", ${theme.scheme === "dark"}, ${rgb.join(", ")}),`;
    });
  return ["internal val presets = listOf(", ...themes, ")", ""].join("\n");
}

export function themeExamples() {
  return Object.values(presets).flatMap((builtIns) => {
    const original = builtIns[0]!;
    const custom = [
      ...["#000000", "#ffffff", "#5476ad", original.background].map((selection) => ({
        ...original,
        selection,
      })),
      {
        ...original,
        background: "#777777",
        surface: "#808080",
        terminal: Array.from({ length: 16 }, (_, i) =>
          i === 1 ? "#990000" : i === 14 ? "#00ffee" : null,
        ),
        syntax: {
          keyword: "#101abc",
          function: "#d819a9",
          string: "#12ca09",
          type: "#ff840a",
          number: "#285fad",
          comment: "#858585",
          italicComments: true,
        },
        text: "#888888",
        accent: "#777777",
      },
      {
        ...original,
        background: "#00FF00",
        surface: "#2000FF",
        text: "#FFFF00",
        accent: "#00FFFF",
      },
    ];
    return [...builtIns, ...custom].map((item: typeof original) => {
      const { terminal, selection, syntax, ...theme } = item;
      const { tokens, adjusted } =
        item === original ? { tokens: {}, adjusted: item } : derive(item);
      return {
        theme,
        builtIn: builtIns.includes(item),
        tokens,
        blueAndOrange: item === original ? undefined : derive(item, "blue-orange").tokens,
        terminal,
        selection,
        syntax,
        palette: terminalColours(adjusted, adjusted.background),
      };
    });
  });
}
