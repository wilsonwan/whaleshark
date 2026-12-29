import { missionLimits } from "../packages/protocol/src/index.ts";

const verbs = [
  "Show",
  "Print",
  "Sort",
  "Count",
  "Repair",
  "Explain",
  "Shorten",
  "Copy",
  "Colour",
  "Import",
  "Check",
  "Rename",
  "Group",
  "Search",
  "Translate",
  "Undo",
];

const things = [
  "the list of seeds",
  "a watering plan",
  "the map of the beds",
  "the harvest of a week",
  "the calendar of the season",
  "a borrowed tool",
  "the notes of a neighbour",
  "the order of the rows",
  "a frost warning",
  "the photos of a plant",
  "the key of the shed",
  "the prices of the market",
  "a shared basket",
  "the rain of last month",
  "the names of the weeds",
];

const sentences = [
  "The list opens with the newest entry first.",
  "A bed without a plan now says so, and offers to make one from the plan of last year.",
  "It works.",
  "Two of the tests failed at first, because they counted the seeds before the packet was open, so I changed the order in which they run.",
  "The map keeps its place when a bed is added.",
  "I left the old names in place, since three other screens still read them.",
  "Printing takes a second and a half on a slow printer, and nobody has to wait for it.",
  "The calendar begins on the first day after the frost.",
  "Nothing is lost when the power goes out in the middle of a harvest: the last basket is counted again on the next start.",
  "There is one open point.",
  "The colour of a plant follows its water, from pale to dark, and has a word beside it for people who cannot tell the two apart.",
  "Neighbours see only the tools that somebody shared with them.",
  "The search finds a weed by its leaves as well as by its name.",
];

const listing = `The order is:

1. Read the packets.
2. Sort them by month.
3. Fill the calendar, and leave a week free for rain.`;

const code = `\`\`\`ts
export function daysUntilHarvest(sown: number, growsFor: number, today: number): number {
  return Math.max(0, sown + growsFor - today);
}
\`\`\``;

const almostFull = 190;

const at = <T>(list: readonly T[], index: number): T => list[index % list.length]!;

/** `count` sentences, always the same ones for the same `index`. */
export const prose = (index: number, count: number) =>
  Array.from({ length: count }, (_, place) => at(sentences, index * 5 + place)).join(" ");

/** A title for each index, no two the same. Every ninth is almost as long as the title of a part may be. */
export function titleOf(index: number): string {
  const round = Math.floor(index / (verbs.length * things.length));
  const short = `${at(verbs, index)} ${at(things, index + Math.floor(index / verbs.length))}${round > 0 ? `, round ${round + 1}` : ""}`;
  if (index % 9 !== 4) return short;
  const long = `${short}: ${prose(index, 6)}`;
  return long.slice(0, Math.min(almostFull, missionLimits.partTitle)).trimEnd();
}

/** The text of an answer. A few have many paragraphs, a list or code. */
export function answerOf(index: number): string {
  const said = prose(index, 1 + (index % 4));
  if (index % 40 === 17)
    return Array.from({ length: 30 }, (_, place) => prose(index + place, 4)).join("\n\n");
  if (index % 7 === 3) return `${said}\n\n${code}`;
  if (index % 5 === 2) return `${said}\n\n${listing}`;
  return said;
}

export const outputOf = (index: number) =>
  Array.from(
    { length: 4 + (index % 20) },
    (_, line) => `ok ${line + 1} ${at(sentences, index + line)}\n`,
  ).join("");
