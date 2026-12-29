import { missionColors, type MissionColor } from "@whaleshark/protocol";

const known: readonly string[] = missionColors;

/** The colour that a word means here. Undefined for none, which a word of a later app is too. */
export const colourOf = (word: string | undefined): MissionColor | undefined =>
  known.includes(word ?? "") ? (word as MissionColor) : undefined;

/** Of an icon in the colour, or undefined to keep the one around it. */
export function inkOf(word: string | undefined) {
  const colour = colourOf(word);
  return colour && `var(--look-${colour})`;
}

/** Of an area in the colour that text stands on, or undefined for none. */
export function tintOf(word: string | undefined) {
  const colour = colourOf(word);
  return colour && `var(--look-${colour}-soft)`;
}
