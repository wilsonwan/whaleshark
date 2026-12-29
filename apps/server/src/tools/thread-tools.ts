import {
  errorCode,
  maxMessageLength,
  maxWrittenLength,
  missionIdSchema,
  missionLimits,
  partHasRun,
  withThreadTitles,
  type Attachment,
} from "@whaleshark/protocol";
import { z } from "zod";
import { takenKinds } from "../adapter.ts";
import { cutString } from "../item-size.ts";
import { goOnThere, type AskedStart } from "../missions/left-threads.ts";
import type { StoredStart } from "../missions/suggestion-store.ts";
import { chooseAnew } from "../missions/suggestions.ts";
import type { AwayThread } from "../missions/away-threads.ts";
import { quietWords } from "../missions/quiet-words.ts";
import { threadLink } from "../missions/thread-link.ts";
import { waiting } from "../missions/waiting-starts.ts";
import { fence } from "../missions/words.ts";
import {
  ActionError,
  ListingError,
  maxForwardedMessageLength,
  sender,
  type SentBy,
} from "../sessions.ts";
import { textInput } from "./catalogue.ts";
import {
  computerInput,
  startSession,
  tool as sessionTool,
  withPassedFiles,
  type Conversation,
  type PassedOn,
} from "./session-tools.ts";
import { startChoices } from "./suggest-tool.ts";

const id = missionIdSchema.length(22);

/** What a message to a thread is made of. */
const messageInput = {
  personsWords: z
    .boolean()
    .optional()
    .describe(
      "Pass on the person's message with its files, word for word. Set it when their message has one subject.",
    ),
  text: textInput(maxForwardedMessageLength)
    .regex(/\S/u)
    .optional()
    .describe(
      "With personsWords, a note of what the thread cannot know, left out when there is nothing. Without, the whole message in your words.",
    ),
  begins: z.string().min(3).max(100).regex(/\S/u).optional(),
  wakeMe: z.boolean().optional(),
};

type Message = Pick<z.output<z.ZodObject<typeof messageInput>>, "text" | "personsWords" | "begins">;

const hasMessage = ({ text, personsWords, begins }: Message) =>
  personsWords ? true : text !== undefined && begins === undefined;

const startInput = z
  .strictObject({
    part: id.optional(),
    title: textInput(missionLimits.partTitle)
      .regex(/^[^\p{Cc}]*\S[^\p{Cc}]*$/u)
      .optional(),
    computer: computerInput.describe(
      "Runs it on another computer. Without room that is refused, and does not wait in line.",
    ),
    ...messageInput,
    ...startChoices,
  })
  .refine((input) => (input.part === undefined) !== (input.title === undefined))
  .refine((input) => hasMessage(input) || (input.part !== undefined && !input.begins));

const followUpInput = z
  .strictObject({ thread: id, ...messageInput, now: z.boolean().optional() })
  .refine(hasMessage);

const tool = <Input, Output>(entry: Parameters<typeof sessionTool<Input, Output>>[0]) =>
  sessionTool({ ...entry, area: "projects" });

interface Prepared {
  text: string;
  /** Present when the text and the files are what the person wrote. */
  passed?: PassedOn & { files: readonly Attachment[] };
}

type PersonsWords = ReturnType<Conversation["missions"]["personMessage"]>;

const linksTo = (
  server: Conversation,
  caller: string,
  { threads }: Pick<PersonsWords, "threads">,
  maxTitle: number = missionLimits.partTitle,
) =>
  threads
    .map(({ id, title }) =>
      threadLink({ id, title: cutString(server.scrub(caller, title), maxTitle) }),
    )
    .join(", ");

/** The message for a thread: the coordinator's own, or what the person wrote with its note. */
function prepare(
  server: Conversation,
  caller: string,
  message: Message,
  /** Refuses words that name another thread. */
  check: (words: PersonsWords) => void,
): Prepared {
  const { personsWords, begins } = message;
  const text = message.text && withThreadTitles(message.text);
  if (!personsWords) return { text: server.forwarded(caller, text!) };
  const words = server.missions.personMessage(caller, begins);
  check(words);
  return {
    text: server.forwarded(caller, words.text, maxMessageLength),
    passed: {
      files: words.attachments,
      forwarded: text === undefined ? {} : { note: server.forwarded(caller, text) },
    },
  };
}

const maxLinks = 20;
const maxListedTitle = 60;

/** Refuses another thread while one that a changed message had started waits for the new words. */
function checkGoesOn(server: Conversation, caller: string, asked: AskedStart) {
  const threads = server.missions.goOnFirst(caller, asked).slice(0, maxLinks);
  if (!threads.length) return;
  const links = linksTo(server, caller, { threads }, maxListedTitle);
  const waits = threads.some(({ id }) => server.missions.isInLine(caller, id));
  throw new ListingError(errorCode.notAllowed, goOnThere(links, threads.length, waits));
}

/** For another computer, which gets no files and has one text for all of a message. */
function wholeText({ text, passed }: Prepared): string {
  if (!passed) return text;
  if (passed.files.length)
    throw new ActionError(
      "invalid_input",
      "The message has files, and files cannot be sent to another computer yet. Push them, or write in text what matters",
    );
  const { note } = passed.forwarded;
  const words = fence("the words of the person", text);
  return note === undefined ? words : `${note}\n\n${words}`;
}

const passedOn = ({ text, passed }: Prepared) =>
  passed && { passedOn: Array.from(text).slice(0, 100).join("") };

async function start(
  server: Conversation,
  caller: string,
  given: z.output<typeof startInput>,
  signal: AbortSignal,
  log: (detail: string) => void,
  started: number,
) {
  const hasTask = given.text !== undefined && !given.personsWords;
  server.missions.checkMayStart(caller, hasTask ? undefined : given.part);
  checkGoesOn(server, caller, given);
  if (given.part !== undefined && server.missions.isInLine(caller, given.part))
    return waiting(given.part);
  const { part, title, computer, text, personsWords, begins, wakeMe, ...chosen } = given;
  const project = server.missions.coordinated(caller).id;
  const choices = { ...chosen, folder: server.missions.folderNamed(project, chosen.folder, part) };
  const on = computer === undefined ? undefined : server.missions.away.computerFor(computer);
  const kept = part === undefined ? undefined : server.missions.keptSuggestion(caller, part);
  const { agent, model, thinkingLevel, folder, worktree, baseBranch, branch } = kept
    ? chooseAnew(kept.start, choices)
    : choices;
  const usesTask = text === undefined && !personsWords;
  if (usesTask && !kept)
    throw new ActionError("invalid_input", "Give text. This part is no suggestion with a task");
  const message: Prepared = usesTask
    ? { text: server.forwarded(caller, kept!.task) }
    : prepare(server, caller, { text, personsWords, begins }, (words) => {
        const [named, ...others] = words.threads;
        if (!named || others.length || named.id === part) return;
        if (!words.names.some(({ name }) => words.text.trimStart().startsWith(`@${name}`))) return;
        if (named.session === null && partHasRun(named.state))
          throw new ActionError(
            errorCode.notAllowed,
            "The named thread’s conversation was deleted. It cannot receive messages or be started",
          );
        throw new ActionError(
          errorCode.notAllowed,
          `The message begins with the name of ${linksTo(server, caller, words)}. Pass it on to that thread with mission_follow_up. If the person wants a new thread, write its task in text, without personsWords`,
        );
      });
  const note = message.passed?.forwarded.note;
  const awayTask = on && wholeText(message);
  const wanted = {
    part,
    title:
      title && cutString(server.scrub(caller, withThreadTitles(title)), missionLimits.partTitle),
    task: note === undefined ? message.text : `${note}\n\n${message.text}`,
    isAway: !!on,
    folder,
    agent,
    model,
    thinkingLevel,
  };
  if (!on && server.missions.mustWait(caller, part)) {
    const start: StoredStart = {
      ...(kept ? chooseAnew(kept.start, choices) : { ...choices, planned: true }),
      ...(usesTask && kept!.start.changed && { changed: true }),
      ...(!usesTask && { message: { text: message.text, ...message.passed } }),
      ...(wakeMe && { wakeMe }),
    };
    const thread = await server.missions.putInLine(caller, wanted, start, signal);
    return { ...waiting(thread), ...passedOn(message) };
  }
  const place = server.missions.reserve(caller, wanted);
  if (on) {
    const where = { worktree, baseBranch, branch };
    const task = { task: awayTask!, wakeMe, ...where };
    const result = await server.missions.away.begin(server, caller, on, place, task, signal);
    return { ...result, ...passedOn(message) };
  }
  let sent = false;
  try {
    const result = await startSession(
      server,
      caller,
      {
        worktree,
        baseBranch,
        branch,
        ...place.worker,
        text: message.text,
        project: place.folder,
        title: place.part.title,
      },
      signal,
      log,
      started,
      {
        place,
        passed: message.passed,
        suggestion: kept && (usesTask && kept.start.changed ? { changed: true } : {}),
        wakeMe,
      },
    );
    sent = "sent" in result && result.sent;
    return { thread: place.part.id, ...result, ...passedOn(message) };
  } finally {
    place.release(sent);
  }
}

/** The question that a follow-up answers. Undefined when the thread waits with none. */
function openQuestion(server: Conversation, session: string): string | undefined {
  const open = server.openQuestions(session);
  if (!open.length) return undefined;
  const [first] = open;
  if (open.length === 1 && first!.takesWords) return first!.request;
  throw new ActionError(
    errorCode.notAllowed,
    `The thread waits with several questions, or with one that takes only its choices. Answer with session_answer: session ${session}, request ${first!.request}`,
  );
}

/** Reaches the coordinator at the moment when it would write that it passed something on. */
const lineNote = `The person sees a line for this. If you have nothing else to tell them, write only ${quietWords}.`;

const prepareFor = (
  server: Conversation,
  caller: string,
  given: z.output<typeof followUpInput>,
): Prepared =>
  prepare(server, caller, given, (words) => {
    if (!words.threads.length || words.threads.some(({ id }) => id === given.thread)) return;
    throw new ActionError(
      errorCode.notAllowed,
      `The message names ${linksTo(server, caller, words)}, and not this thread. To tell another thread something, write it in text, without personsWords`,
    );
  });

async function followUpAway(
  server: Conversation,
  caller: string,
  given: z.output<typeof followUpInput>,
  thread: AwayThread,
  signal: AbortSignal,
) {
  const { now, wakeMe } = given;
  const message = prepareFor(server, caller, given);
  const text = wholeText(message);
  const result = await server.missions.away.followUp(caller, thread, { text, now, wakeMe }, signal);
  return { ...result, note: lineNote, ...passedOn(message) };
}

async function followUp(
  server: Conversation,
  caller: string,
  given: z.output<typeof followUpInput>,
  signal: AbortSignal,
  log: (detail: string) => void,
) {
  const { thread, now, wakeMe } = given;
  const away = server.missions.away.find(server.missions.coordinated(caller).id, thread);
  if (away) return followUpAway(server, caller, given, away, signal);
  const session = server.missions.threadSession(caller, thread);
  log(session);
  const { agent } = server.session(session).data;
  const adapter = server.adapter(agent);
  const request = openQuestion(server, session);
  if (request !== undefined && given.personsWords && given.text !== undefined)
    throw new ActionError(
      "invalid_input",
      "The thread waits with a question, and an answer has no place for a note. Give personsWords or text, not both",
    );
  const message = prepareFor(server, caller, given);
  const from: SentBy = {
    [sender]: {
      session: caller,
      signal,
      check: () => server.checkMessage(caller, { session }),
      accepted: () => server.missions.noteThread(caller, session, "sent", wakeMe),
      ...(message.passed && { forwarded: message.passed.forwarded }),
    },
  };
  const result = { thread, session, note: lineNote };
  if (request !== undefined) {
    const written = server.forwarded(caller, message.text, maxWrittenLength);
    const takes = { ...takenKinds(adapter), audio: false };
    await withPassedFiles(server, from, message.passed?.files, takes, true, (attachments) =>
      server.answer({
        session,
        request,
        answer: {
          kind: "question",
          answers: [{ chosen: [], written: written || null, attachments }],
        },
        ...from,
        mayAnswer: true,
      }),
    );
    from[sender].accepted?.();
    return { ...result, delivery: "answered", ...passedOn(message) };
  }
  await withPassedFiles(
    server,
    from,
    message.passed?.files,
    takenKinds(adapter),
    true,
    (attachments) =>
      server.send({
        session,
        delivery: now && adapter.capabilities.steer ? "steer" : "queue",
        text: message.text,
        attachments,
        ...(attachments && { again: true }),
        ...from,
      }),
  );
  return { ...result, delivery: from[sender].delivery!.delivery, ...passedOn(message) };
}

const personsWordsHelp =
  "With personsWords the server passes on the person's latest message in this chat with its files, word for word, and text is what you add. begins, its first words, takes an earlier message.";
const wakeMeHelp = "Set wakeMe when you have to go on as soon as this thread ends.";

export const threadTools = [
  tool({
    name: "mission_start_session",
    title: "Start a thread",
    description: `For the coordinator of a project: start a thread for a new subject with a title, or for work in the plan with its part. When the person's message has one subject, begin the thread with personsWords, also when it says things like “in a new thread”: it gets their latest message with its files, word for word, or with begins, its first words, an earlier one. text is then a note of what else it has to know: what “the first of them” means, how to commit, which files belong to others. Write the task yourself only when the message has several subjects or the work does not come from one. For a suggestion that the person said yes to, its id as part is enough. The thread gets the goal, rules and memory by itself, and at most your permissions. Give another agent or model only when the person wants it for this task. folder takes the name or id of a folder. ${wakeMeHelp} Without room it waits in line and starts by itself. You are woken when there is news.`,
    input: startInput,
    choosesComputer: true,
    askFirst: true,
    run: start,
  }),
  tool({
    name: "mission_follow_up",
    title: "Go on in a thread",
    description: `For the coordinator of a project: write to a thread that still has a conversation, including a resolved one. thread is the id in its link, not the one of its session. “@” with the title of a thread in the person's message means that thread. ${personsWordsHelp} When the thread waits with a question, this is the answer. A thread that works reads it after its turn, or with now during it. ${wakeMeHelp}`,
    input: followUpInput,
    askFirst: true,
    run: followUp,
  }),
  tool({
    name: "mission_reports",
    title: "Choose when to report on threads",
    description:
      "For the coordinator of a project: set each to true when the person wants to hear of each thread as soon as it is done, and to false when they want one message once no thread works any more, which is how it is at first. “Only tell me when something is finished” is a wish for that one message, so leave it as it is.",
    input: z.strictObject({ each: z.boolean() }),
    run(server, caller, { each }) {
      server.missions.setReports(server.missions.coordinated(caller).id, each);
      return { each };
    },
  }),
  tool({
    name: "mission_close",
    title: "Resolve this thread",
    description:
      "For a thread of a project: call it when the task is finished, no file was made or changed, and there is nothing else to look at, then write your last message. The thread is resolved when this turn ends well. It stays open when there is something to look at, and a file is that also when it is committed or merged. Refused while it has an open pull request.",
    input: z.strictObject({
      changedFiles: z
        .boolean()
        .optional()
        .describe(
          "Always say it. true when any file was made, changed, moved or removed in this thread, also with a command, and also when it is committed or merged by now. Files that were only there for the work itself and are gone, or lie in a temporary folder, do not count.",
        ),
    }),
    run: (server, caller, { changedFiles }) => server.missions.closeThread(caller, changedFiles),
  }),
];
