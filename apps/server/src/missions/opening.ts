import { errorCode } from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";
import type { Definition, StoredMission } from "./store.ts";

type Goal = Pick<Definition, "goal" | "standIn">;

/** The goal that the person gave, or undefined while the name of the project stands in for it. */
export const givenGoal = ({ goal, standIn }: Goal) => (standIn?.goal === goal ? undefined : goal);

export function goalFrom(title: string): Goal {
  if (!/\S/u.test(title))
    throw new MethodError(
      errorCode.invalidParams,
      "The name needs a letter as long as the project has no goal.",
    );
  return { goal: title, standIn: { goal: title } };
}

/** The project after a change. A new name also takes the place of a goal that nobody gave. */
export function changed(current: StoredMission, changes: Partial<Definition>): StoredMission {
  const { standIn, ...next } = { ...current, ...changes };
  const isGiven = givenGoal({ ...next, standIn }) !== undefined;
  if (changes.endless === false && !isGiven)
    throw new MethodError(
      errorCode.notAllowed,
      "Give the project a goal first. It needs one before it can have an end.",
    );
  if (isGiven) return next;
  const { title, goal } = changes;
  return {
    ...next,
    ...(title !== undefined && goal === undefined ? goalFrom(title) : { standIn }),
  };
}

export const noGoal =
  "The person has given this project no goal yet, only its name. Do not make one up.";

export const beforeTheFirstMessage =
  "The person has not written yet, so start nothing. Suggest the work with mission_suggest, and end your turn";

/** What the coordinator is told until it has written something in the chat. */
export const beginning = (suggests: boolean) =>
  [
    "This project is new. Until you have written in this chat, the following goes before the general instructions above:",
    "- The goal says what the person wants in the end. It is not yet an order to begin.",
    "- Answer the message. If it asks for work, do that work as usual. If it does not, offer in one sentence to begin, and start nothing.",
    "- Before asking anything, read the goal and the rules and look in the folders. Use mission_file to look at the files that the project keeps. Read the files that matter for the goal or the message, including those the goal names. Never ask for something that stands there.",
    "- Read nothing outside of this project unless the person asks for it: no other sessions, projects or folders.",
    ...(suggests
      ? [
          "- When it fits the message, suggest one to four first pieces of work in the same answer with mission_suggest. Give each a clear title, and say in its text what done looks like.",
        ]
      : []),
  ].join("\n");

/** The message of the turn that the first project of a computer gets by itself. */
export const firstTurn = [
  "The person just made this project and has not written yet. No person wrote this.",
  "- Look at the goal, the folders and the files that the project keeps. Read the relevant files with mission_file before you answer.",
  "- Suggest one to four first pieces of work with mission_suggest. Give each a clear title, and say in its text what done looks like. The person sees them as suggestions.",
  "- Ask at most one question, and only if the answer changes what to do first.",
  "- Start no session and no automation, and change no files. The person decides.",
  "- End with a few sentences: what you found, and what you suggest.",
].join("\n");
