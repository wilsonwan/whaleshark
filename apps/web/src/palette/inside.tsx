import { useEffect, useState } from "react";
import {
  placesOf,
  type FoundInside,
  type InsideAnswer,
  type SearchedMission,
  type SessionSource,
} from "../sessions";
import { Revealed } from "../ui/Revealed";

const typingMs = 200;
const slowMs = 800;

/** The text once nobody typed for a moment. Empty at once when it is emptied. */
export function useSettled(text: string): string {
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(text), text ? typingMs : 0);
    return () => clearTimeout(timer);
  }, [text]);
  return text && settled;
}

export interface Inside {
  places: FoundInside[];
  /** The computers that take long to answer. */
  slow: string[];
  failed: string[];
  /** The computers that still read older conversations. */
  reading: string[];
  /** The computers that do not know how to look for older places in one project. */
  cut: string[];
  /** A computer has not answered yet. */
  waiting: boolean;
}

const nothing: Inside = { places: [], slow: [], failed: [], reading: [], cut: [], waiting: false };

/**
  What is found inside conversations, or with a project only inside those of the project. Earlier
  places stay until the first answer to a new text.
*/
export function useInside(
  source: SessionSource,
  text: string,
  revision?: number,
  within?: SearchedMission,
): Inside {
  const [inside, setInside] = useState(nothing);
  const machine = within?.machine;
  const mission = within?.mission;
  useEffect(() => {
    if (!text) {
      setInside(nothing);
      return;
    }
    const answers = new Map<string, InsideAnswer>();
    let late = false;
    const show = () => {
      const all = [...answers.values()];
      const named = (wanted: (answer: InsideAnswer) => boolean) =>
        all.filter(wanted).map(({ name }) => name);
      const searching = all.filter(({ state }) => state === "searching");
      setInside((before) => ({
        places: searching.length === all.length && !late ? before.places : placesOf(all),
        slow: late ? searching.map(({ name }) => name) : [],
        failed: named(({ state }) => state === "failed"),
        reading: named((answer) => answer.state === "found" && !answer.complete),
        cut: named((answer) => answer.state === "found" && !!answer.cut),
        waiting: searching.length > 0,
      }));
    };
    const stop = source.searchInside(
      text,
      (answer) => {
        answers.set(answer.computer, answer);
        show();
      },
      ...(machine !== undefined && mission !== undefined ? [{ machine, mission }] : []),
    );
    if (answers.size === 0) setInside(nothing);
    const timer = setTimeout(() => {
      late = true;
      show();
    }, slowMs);
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [source, text, revision, machine, mission]);
  return text ? inside : nothing;
}

const on = (names: readonly string[]) => {
  const known = names.filter(Boolean);
  return known.length > 0 ? ` on ${known.join(", ")}` : "";
};

/** What is missing from the places found. */
export function insideNotes({ slow, failed, reading, cut }: Inside): string[] {
  return [
    slow.length ? `Searching conversations${on(slow)}…` : "",
    failed.length ? `Could not search conversations${on(failed)}` : "",
    reading.length ? `Older conversations${on(reading)} are still being read` : "",
    cut.length ? `Older messages may be missing until the server${on(cut)} is updated` : "",
  ].filter(Boolean);
}

export function FoundLine({ line }: Pick<FoundInside, "line">) {
  return (
    <span className="line-clamp-2 wrap-anywhere text-small text-muted">
      {line.map(({ text, found }, index) =>
        found ? (
          <mark key={index} className="rounded-mark bg-accent-soft px-0.5 text-primary">
            <Revealed text={text} />
          </mark>
        ) : (
          <Revealed key={index} text={text} />
        ),
      )}
    </span>
  );
}
