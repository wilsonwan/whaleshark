import {
  findNames,
  findThreads,
  maxNamedThreads,
  startsWithCommand,
  type Forwarded,
  type NamedThreads,
} from "@whaleshark/protocol";
import { quietWords } from "./quiet-words.ts";
import { threadLink } from "./thread-link.ts";

/** A message as it stands in a conversation. */
export interface SentWords {
  text: string;
  names?: NamedThreads | undefined;
  forwarded?: Forwarded | undefined;
}

interface Nameable {
  id: string;
  title: string;
  /** Whether it left the plan. A name then means it only when no thread of the plan fits. */
  isOld?: boolean;
}

export type KnownThread = Nameable & { state: string } & (
    | { session: string | null }
    | { hasStarted: boolean }
  );

const hasConversation = (thread: KnownThread) =>
  "hasStarted" in thread ? thread.hasStarted : thread.session !== null;

/** The most files, unclear names, and threads of one unclear name that are listed. */
const maxListed = 20;

/** Each name in a text with the threads that it can mean. */
export const threadsNamed = <Thread extends Nameable>(text: string, all: readonly Thread[]) =>
  findThreads(text, all).map(({ name, threads }) => {
    const planned = threads.filter(({ isOld }) => !isOld);
    return { name, threads: planned.length ? planned : threads };
  });

/** The threads that a message of the person names. A name that fits several names none. */
export function namesIn(text: string, threads: readonly Nameable[]): NamedThreads | undefined {
  if (startsWithCommand(text)) return undefined;
  const names = new Map(
    threadsNamed(text, threads).flatMap(({ name, threads: [thread, ...others] }) =>
      thread && !others.length ? [[name, { id: thread.id, name }] as const] : [],
    ),
  );
  return names.size ? [...names.values()].slice(0, maxNamedThreads) : undefined;
}

function standing(thread: KnownThread) {
  const name = `${threadLink(thread)}, ${thread.state}`;
  if (hasConversation(thread)) return name;
  if (thread.state === "resolved")
    return `${name} (its conversation was deleted and it cannot receive messages or be started)`;
  return `${name}, not started yet`;
}

function directions(threads: readonly KnownThread[]) {
  const follows = threads.some(hasConversation);
  const starts = threads.some((thread) => !hasConversation(thread) && thread.state === "suggested");
  return [
    follows &&
      "For work in each named thread that still has a conversation, use mission_follow_up with personsWords once. This also reopens a resolved thread with a conversation.",
    starts &&
      "When the person asks, start a named suggestion with mission_start_session and its id as part.",
    follows || starts
      ? "Send it to no other thread, and to a new one only when the person asks for a new one."
      : "Do not send the message to another thread.",
    "Answer here what is a question about a thread and what you know or can read.",
    (follows || starts) && `When you only passed something on, write only ${quietWords}.`,
  ]
    .filter(Boolean)
    .join(" ");
}

const asking =
  "Whaleshark picks none of them. When the message does not make clear which one is meant, ask the person.";

/** The files of the project that a text names, for an agent that would look in its folder. */
export function filesNamed(text: string, paths: readonly string[]): string | undefined {
  const byName = new Map(paths.flatMap((path) => [path, `"${path}"`].map((name) => [name, path])));
  const named = new Set(findNames(text, byName.keys()).map(({ name }) => byName.get(name)!));
  if (!named.size) return undefined;
  const lines = [...named].slice(0, maxListed).map((path) => `- “${path}”`);
  return `The message names files that the project keeps. They are not in your folder: mission_file reads them.\n${lines.join("\n")}`;
}

/** What the coordinator reads before a message of the person that names something with "@". */
export function namedNote(
  { text, names = [] }: SentWords,
  threads: readonly KnownThread[],
  paths: readonly string[],
): string | undefined {
  if (startsWithCommand(text)) return undefined;
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const known = new Set(names.map(({ name }) => name));
  const named = names.flatMap(({ id, name }) => {
    const thread = byId.get(id);
    return thread ? { name, thread } : [];
  });
  const unclear = new Map(
    threadsNamed(text, threads).flatMap(({ name, threads }) =>
      known.has(name) ? [] : [[name, threads] as const],
    ),
  );
  const files = filesNamed(text, paths);
  const parts = [
    ...(named.length
      ? [
          `With “@” the person names threads of this project:\n${named
            .map(({ name, thread }) => `- “@${name}” is ${standing(thread)}`)
            .join("\n")}`,
          directions(named.map(({ thread }) => thread)),
        ]
      : []),
    ...(unclear.size
      ? [
          `Which thread is meant is not clear:\n${[...unclear]
            .slice(0, maxListed)
            .map(([name, fits]) => {
              const some = fits.slice(0, maxListed).map(standing).join("; or ");
              const others = fits.length - maxListed;
              return `- “@${name}” can be ${some}${others > 0 ? `; or ${others} more` : ""}`;
            })
            .join("\n")}\n${asking}`,
        ]
      : []),
    ...(files ? [files] : []),
  ];
  if (!parts.length) return undefined;
  return [
    "This comes from Whaleshark, not from the person.",
    ...parts,
    "The message follows.",
  ].join("\n\n");
}
