import {
  createHighlighterCore,
  type GrammarState,
  type HighlighterCore,
  type LanguageRegistration,
  type ThemeRegistrationRaw,
} from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { bundledLanguages, bundledLanguagesInfo } from "shiki/langs";
import css from "shiki/langs/css.mjs";
import diff from "shiki/langs/diff.mjs";
import go from "shiki/langs/go.mjs";
import html from "shiki/langs/html.mjs";
import javascript from "shiki/langs/javascript.mjs";
import json from "shiki/langs/json.mjs";
import jsx from "shiki/langs/jsx.mjs";
import kotlin from "shiki/langs/kotlin.mjs";
import markdown from "shiki/langs/markdown.mjs";
import python from "shiki/langs/python.mjs";
import rust from "shiki/langs/rust.mjs";
import shellscript from "shiki/langs/shellscript.mjs";
import sql from "shiki/langs/sql.mjs";
import toml from "shiki/langs/toml.mjs";
import tsx from "shiki/langs/tsx.mjs";
import typescript from "shiki/langs/typescript.mjs";
import yaml from "shiki/langs/yaml.mjs";

import type { HighlightedCode } from "./highlight";

/*
  Code highlighting with shiki's core and its JavaScript regular expression engine, which
  needs no WebAssembly. Each token gets a class, not a colour, so switching between light and
  dark recolours code without highlighting it again. Common languages are bundled into this
  module, which loads with the first code block. Others load the first time a block needs them.
*/

/*
  The theme names a token for each kind of code token. Each one stands for a class, which
  colours the text with that token from tokens.css.
*/
const kinds = {
  "var(--text-primary)": "",
  "var(--syn-kw)": "text-syn-kw",
  "var(--syn-fn)": "text-syn-fn",
  "var(--syn-str)": "text-syn-str",
  "var(--syn-type)": "text-syn-type",
  "var(--syn-num)": "text-syn-num",
  "var(--text-muted)": "text-muted",
} as const;

type Placeholder = keyof typeof kinds;

const rules: Array<[Placeholder, string[]]> = [
  [
    "var(--syn-kw)",
    [
      "keyword",
      "storage",
      "keyword.operator.new",
      "keyword.operator.expression",
      "keyword.operator.word",
      "keyword.operator.logical.python",
      "variable.language",
      "entity.name.tag",
      "markup.heading",
      "punctuation.definition.heading",
    ],
  ],
  ["var(--text-primary)", ["keyword.operator", "punctuation", "meta.brace"]],
  [
    "var(--syn-fn)",
    [
      "entity.name.function",
      "support.function",
      "meta.function-call.generic",
      "entity.other.attribute-name",
      "support.type.property-name",
      "meta.object-literal.key",
      "variable.other.property.yaml",
      "entity.name.tag.yaml",
      "support.type.property-name.toml",
      "markup.underline.link",
    ],
  ],
  [
    "var(--syn-str)",
    [
      "string",
      "punctuation.definition.string",
      "string.regexp",
      "constant.character.escape",
      "markup.inserted",
      "punctuation.definition.inserted",
      "markup.inline.raw",
    ],
  ],
  [
    "var(--syn-type)",
    [
      "entity.name.type",
      "entity.name.class",
      "entity.name.namespace",
      "entity.other.inherited-class",
      "support.type",
      "support.class",
      "storage.type.primitive",
      "storage.type.numeric.go",
      "storage.type.string.go",
      "entity.name.type.primitive",
      "meta.diff.range",
      "meta.diff.header",
      "markup.changed",
      "entity.name.section",
    ],
  ],
  [
    "var(--syn-num)",
    [
      "constant.numeric",
      "constant.language",
      "constant.other.color",
      "support.constant",
      "keyword.other.unit",
      "markup.deleted",
      "punctuation.definition.deleted",
    ],
  ],
  ["var(--text-muted)", ["comment", "punctuation.definition.comment", "string.quoted.docstring"]],
];

const theme: ThemeRegistrationRaw = {
  name: "whaleshark",
  type: "light",
  fg: "var(--text-primary)",
  bg: "var(--bg-surface)",
  settings: [
    { settings: { foreground: "var(--text-primary)", background: "var(--bg-surface)" } },
    ...rules.map(([foreground, scope]) => ({ scope, settings: { foreground } })),
  ],
};

const bundled: LanguageRegistration[][] = [
  typescript,
  tsx,
  javascript,
  jsx,
  json,
  shellscript,
  python,
  rust,
  go,
  kotlin,
  css,
  html,
  markdown,
  yaml,
  toml,
  sql,
  diff,
];

let highlighter: Promise<HighlighterCore> | null = null;

function getHighlighter() {
  highlighter ??= createHighlighterCore({
    themes: [theme],
    langs: bundled,
    engine: createJavaScriptRegexEngine(),
  });
  return highlighter;
}

/** Loads a language the highlighter knows. False for one it does not. */
async function loadLanguage(core: HighlighterCore, lang: string): Promise<boolean> {
  if (core.getLoadedLanguages().includes(lang)) return true;
  const load = (
    bundledLanguages as Record<string, () => Promise<{ default: LanguageRegistration[] }>>
  )[lang];
  if (!Object.hasOwn(bundledLanguages, lang) || !load) return false;
  await core.loadLanguage((await load()).default);
  return true;
}

/** Lines tokenised before the highlighter lets the window draw again. */
const linesPerChunk = 400;

const yieldToWindow = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** The display name of every language the highlighter knows, by its id and its aliases. */
export const languageNames: ReadonlyMap<string, string> = new Map(
  bundledLanguagesInfo.flatMap((info) =>
    [info.id, ...(info.aliases ?? [])].map((name) => [name, info.name] as const),
  ),
);

/** Highlights code. Resolves null for a language the highlighter does not know. */
export async function tokenize(lang: string, text: string): Promise<HighlightedCode | null> {
  const core = await getHighlighter();
  const id = lang.toLowerCase();
  if (!(await loadLanguage(core, id))) return null;
  const lines = text.replace(/\n$/, "").split("\n");
  const result: HighlightedCode = [];
  let grammarState: GrammarState | undefined;
  for (let start = 0; start < lines.length; start += linesPerChunk) {
    if (start > 0) await yieldToWindow();
    const chunk = lines.slice(start, start + linesPerChunk).join("\n");
    const tokens = core.codeToTokens(chunk, {
      lang: id,
      theme: theme.name!,
      grammarState,
      tokenizeMaxLineLength: 5000,
    });
    grammarState = tokens.grammarState;
    for (const line of tokens.tokens) {
      result.push(
        line.map((token) => ({
          content: token.content,
          className: kinds[(token.color ?? "var(--text-primary)") as Placeholder] ?? "",
        })),
      );
    }
  }
  return result;
}
