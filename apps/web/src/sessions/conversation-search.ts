import type { FoundPiece } from "@whaleshark/protocol";
import type { ArchivePart } from "./merged-archive";
import type { Session } from "./model";
import { ownerOf } from "./owner";
import { families } from "./subagents";
import { translated } from "./whole-id";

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
  /**
    `complete` is false while the computer still reads older conversations. `cut` says that its
    server is too old to look for older places in the project.
  */
  | { state: "found"; places: readonly FoundInside[]; complete: boolean; cut?: boolean }
);

/** A project, by its computer and its id there. */
export interface SearchedMission {
  machine: string;
  mission: string;
}

/**
  Finds words inside conversations. It gives an answer for each computer that can, first that it
  searches and then what it found, each as it comes. Nothing comes after the returned stop. With a
  project, only its computer is asked, and only for the conversations of the project.
*/
export type SearchInside = (
  text: string,
  answer: (from: InsideAnswer) => void,
  within?: SearchedMission,
) => () => void;

/** The places in the conversations that belong to the project. */
export function placesWithin(
  places: readonly FoundInside[],
  sessions: readonly Session[],
  mission: string,
): FoundInside[] {
  const tree = families(sessions);
  return places.filter(({ session }) => {
    const owner = ownerOf(session, tree);
    return owner?.kind === "mission" && owner.id === mission;
  });
}

/** One after another in the order of the places' times, newest first. */
export function placesOf(answers: Iterable<InsideAnswer>): FoundInside[] {
  return [...answers]
    .flatMap((answer) => (answer.state === "found" ? answer.places : []))
    .sort((a, b) => b.time - a.time);
}

export function searchParts(parts: readonly ArchivePart[]): SearchInside {
  return (text, answer, within) => {
    const isAsked = (part: ArchivePart) =>
      !within || part.translate.key("") === translated(within.machine).key("");
    const stops = parts
      .filter((part) => part.ready() && isAsked(part))
      .map((part) =>
        part.source.searchInside(
          text,
          (from) => {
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
          },
          within,
        ),
      );
    return () => {
      for (const stop of stops) stop();
    };
  };
}
