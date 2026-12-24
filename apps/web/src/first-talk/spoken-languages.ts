import { languageTagSchema, maxSpokenLanguages } from "@whaleshark/protocol";

/** The languages the person set in the browser or the system, the most used first. */
export function spokenLanguages(): string[] {
  const tags = navigator.languages.filter((tag) => languageTagSchema.safeParse(tag).success);
  return tags.length ? tags.slice(0, maxSpokenLanguages) : ["en"];
}
