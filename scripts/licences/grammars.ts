import { tidy } from "./entries.ts";

export interface GrammarNotices {
  /** The notices of the grammars that ship. */
  text: string;
  /** The grammars no notice names. */
  missing: readonly string[];
}

const divider = /\n=+\n/;
const copyleftName = /^SPDX:.*(GPL|GNU)/m;
const copyleftText =
  /^\s*GNU (AFFERO |LESSER |LIBRARY )?GENERAL PUBLIC LICENSE\s*$|modify\s+it\s+under\s+the\s+terms\s+of\s+the\s+GNU\s/im;

const grammarsOf = (section: string) =>
  (/^Files?:\s+(.+)$/m.exec(section)?.[1] ?? "")
    .split(",")
    .map((name) => name.trim().replace(/\.json$/, ""))
    .filter(Boolean);

/** Throws when a grammar that ships is under the GPL, the LGPL or the AGPL. */
export function grammarNotices(notice: string, shipped: readonly string[]): GrammarNotices {
  const [introduction = "", ...sections] = notice.replaceAll("\r\n", "\n").split(divider);
  const ships = (name: string) => shipped.includes(name);
  const kept = sections.filter((section) => grammarsOf(section).some(ships));
  const copyleft = kept
    .filter((section) => copyleftName.test(section) || copyleftText.test(section))
    .flatMap(grammarsOf)
    .filter(ships);
  if (copyleft.length > 0)
    throw new Error(`These grammars ship under a copyleft licence: ${copyleft.sort().join(", ")}`);
  const named = new Set(kept.flatMap(grammarsOf));
  return {
    text: tidy([introduction, ...kept].join(`\n${"=".repeat(105)}\n`)),
    missing: shipped.filter((name) => !named.has(name)).sort(),
  };
}
