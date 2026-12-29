import {
  agentIdSchema,
  errorCode,
  maxBaseNameBytes,
  maxBranchNameBytes,
  maxEntityIdLength,
  maxMessageLength,
  maxModelIdLength,
  maxThinkingLevelIdLength,
  maxWrittenLength,
  missionIdSchema,
  missionLimits,
  modelIdSchema,
  thinkingLevelIdSchema,
  withThreadTitles,
  type Attachment,
} from "@whaleshark/protocol";
import { z } from "zod";
import { takenKinds } from "../adapter.ts";
import { cutString } from "../item-size.ts";
import { ActionError, maxForwardedMessageLength, sender, type SentBy } from "../sessions.ts";
import { textInput } from "./catalogue.ts";
import {
  branchName,
  startSession,
  tool as sessionTool,
  withPassedFiles,
  type Conversation,
  type PassedOn,
} from "./session-tools.ts";

const id = missionIdSchema.length(22);
const session = textInput(maxEntityIdLength);

/** What a message to a thread is made of. */
const messageInput = {
  text: textInput(maxForwardedMessageLength).regex(/\S/u).optional(),
  personsWords: z.boolean().optional(),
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
    ...messageInput,
    agent: agentIdSchema.optional(),
    model: modelIdSchema.max(maxModelIdLength).optional(),
    thinkingLevel: thinkingLevelIdSchema.max(maxThinkingLevelIdLength).optional(),
    folder: session.optional(),
    worktree: z.boolean().optional(),
    baseBranch: branchName(maxBaseNameBytes).optional(),
    branch: branchName(maxBranchNameBytes).optional(),
  })
  .refine((input) => (input.part === undefined) !== (input.title === undefined))
  .refine(hasMessage);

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

/** The message for a thread: the coordinator's own, or what the person wrote with its note. */
function prepare(server: Conversation, caller: string, message: Message): Prepared {
  const { personsWords, begins } = message;
  const text = message.text && withThreadTitles(message.text);
  if (!personsWords) return { text: server.forwarded(caller, text!) };
  const words = server.missions.personMessage(caller, begins);
  return {
    text: server.forwarded(caller, words.text, maxMessageLength),
    passed: {
      files: words.attachments,
      forwarded: text === undefined ? {} : { note: server.forwarded(caller, text) },
    },
  };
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
  server.missions.checkMayStart(caller);
  const { part, text: _, personsWords, begins, wakeMe, folder, ...rest } = given;
  const { title, agent, model, thinkingLevel, ...input } = rest;
  const message = prepare(server, caller, { text: given.text, personsWords, begins });
  const note = message.passed?.forwarded.note;
  const place = server.missions.reserve(caller, {
    part,
    title:
      title && cutString(server.scrub(caller, withThreadTitles(title)), missionLimits.partTitle),
    task: note === undefined ? message.text : `${note}\n\n${message.text}`,
    folder,
    agent,
    model,
    thinkingLevel,
  });
  let sent = false;
  try {
    const result = await startSession(
      server,
      caller,
      {
        ...input,
        ...place.worker,
        text: message.text,
        project: place.folder,
        title: place.part.title,
      },
      signal,
      log,
      started,
      { place, passed: message.passed, wakeMe },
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

async function followUp(
  server: Conversation,
  caller: string,
  given: z.output<typeof followUpInput>,
  signal: AbortSignal,
  log: (detail: string) => void,
) {
  const { thread, now, wakeMe } = given;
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
  const message = prepare(server, caller, given);
  const from: SentBy = {
    [sender]: {
      session: caller,
      signal,
      check: () => server.checkMessage(caller, { session }),
      accepted: () => server.missions.noteThread(caller, session, "sent", wakeMe),
      ...(message.passed && { forwarded: message.passed.forwarded }),
    },
  };
  const result = { thread, session };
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
    description: `For the coordinator of a project: start a thread for a new subject with a title, or for work in the plan with its part. The task goes in text as the first message. ${personsWordsHelp} The thread gets the goal, rules and memory by itself, and at most your permissions. It uses the agent and model that the person chose for the project; give others only when the person wants them for this task. ${wakeMeHelp} Refused while as many threads work as the person allows: a task with a title is then kept in the plan. You are woken when there is news.`,
    input: startInput,
    askFirst: true,
    run: start,
  }),
  tool({
    name: "mission_follow_up",
    title: "Go on in a thread",
    description: `For the coordinator of a project: write to a thread that was started before, also a resolved one. thread is the id in its link, not the one of its session. ${personsWordsHelp} When the thread waits with a question, this is the answer. A thread that works reads it after its turn, or with now during it. ${wakeMeHelp}`,
    input: followUpInput,
    askFirst: true,
    run: followUp,
  }),
  tool({
    name: "mission_reports",
    title: "Choose when to report on threads",
    description:
      "For the coordinator of a project: set each to true when the person wants to hear of each thread as soon as it is done, and to false when they want one message once no thread works any more, which is how it is at first.",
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
      "For a thread of a project: call it when the task is finished and there is nothing to look at, then write your last message. The thread is resolved when this turn ends well. Refused while it has an open pull request.",
    input: z.strictObject({}),
    run(server, caller) {
      server.missions.closeThread(caller);
      return { resolves: "when this turn ends" };
    },
  }),
];
