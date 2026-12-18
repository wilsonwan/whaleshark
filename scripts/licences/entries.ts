import { readFileSync } from "node:fs";
import { licenceKey, licencePlaces, type Licence } from "../../apps/web/src/licences/list.ts";

export const tidy = (text: string) => text.replaceAll("\r\n", "\n").trim();

export function licenceText(file: string): string {
  return tidy(readFileSync(new URL(`texts/${file}`, import.meta.url), "utf8"));
}

const alphabetical = new Intl.Collator("en", { numeric: true });

/** Sorts the entries, and joins those of one name and version. Throws when one is incomplete. */
export function finishEntries(entries: readonly Licence[]): Licence[] {
  const found = new Map<string, Licence>();
  const problems: string[] = [];
  for (const entry of entries) {
    const key = licenceKey(entry);
    if (!entry.licence.trim() || /^(?:see licen[cs]e|unlicensed)\b/i.test(entry.licence))
      problems.push(`${key} has no licence name`);
    if (!entry.text.trim()) problems.push(`${key} has no licence text`);
    const known = found.get(key);
    if (known && (known.text !== entry.text || known.licence !== entry.licence))
      problems.push(`${key} has two different licences`);
    const places = licencePlaces.filter(
      (place) => entry.places.includes(place) || known?.places.includes(place),
    );
    found.set(key, { ...entry, places });
  }
  if (problems.length > 0)
    throw new Error(`The licence list is not complete:\n${[...new Set(problems)].join("\n")}`);
  return [...found.values()].sort((a, b) => alphabetical.compare(licenceKey(a), licenceKey(b)));
}
