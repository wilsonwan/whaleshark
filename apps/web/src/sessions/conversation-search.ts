import type { FoundPiece } from "@whaleshark/protocol";
import type { ArchivePart } from "./merged-archive";
import type { Session } from "./model";

/** A place in a conversation where words were found. */
export interface FoundInside {
  session: Session;
  seq: number;
  time: number;
  line: readonly FoundPiece[];
}

/** What one computer has answered so far. */
export type InsideAnswer = { computer: string; name: string } & (
  | { state: "searching" | "failed" }
  /** `complete` is false while the computer still reads older conversations. */
  | { state: "found"; places: readonly FoundInside[]; complete: boolean }
);

/**
  Finds words inside conversations. It gives an answer for each computer that can, first that it
  searches and then what it found, each as it comes. Nothing comes after the returned stop.
*/
export type SearchInside = (text: string, answer: (from: InsideAnswer) => void) => () => void;

/** One after another in the order of the places' times, newest first. */
export function placesOf(answers: Iterable<InsideAnswer>): FoundInside[] {
  return [...answers]
    .flatMap((answer) => (answer.state === "found" ? answer.places : []))
    .sort((a, b) => b.time - a.time);
}

export function searchParts(parts: readonly ArchivePart[]): SearchInside {
  return (text, answer) => {
    const stops = parts
      .filter((part) => part.ready())
      .map((part) =>
        part.source.searchInside(text, (from) => {
          if (part.retired.aborted) return;
          const whose = { computer: part.translate.key(""), name: part.name };
          answer(
            from.state === "found"
              ? {
                  ...from,
                  ...whose,
                  places: from.places.map((place) => ({
                    ...place,
                    session: part.translate.session(place.session),
                  })),
                }
              : { ...from, ...whose },
          );
        }),
      );
    return () => {
      for (const stop of stops) stop();
    };
  };
}
