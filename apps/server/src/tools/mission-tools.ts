import {
  errorCode,
  maxBaseNameBytes,
  maxBranchNameBytes,
  maxEntityIdLength,
  maxItemIdLength,
  missionFileNameSchema,
  missionIdSchema,
  missionIndexFile,
  missionLimits,
  missionPartStates,
} from "@whaleshark/protocol";
import { z } from "zod";
import { cutString } from "../item-size.ts";
import { givenGoal, noGoal } from "../missions/opening.ts";
import { newId } from "../missions/store.ts";
import { maxReportLength, type MarkedPart } from "../missions/words.ts";
import { ActionError, maxForwardedMessageLength } from "../sessions.ts";
import { textInput } from "./catalogue.ts";
import { missionFile } from "./mission-file.ts";
import { fitText, pageFrom } from "./session-results.ts";
import {
  branchName,
  startSession,
  tool as sessionTool,
  type Conversation,
} from "./session-tools.ts";

const id = missionIdSchema.length(22);
const session = textInput(maxEntityIdLength);
const fileName = missionFileNameSchema.max(64);
const offset = z.int().min(0).max(100_000).optional();
const line = (max: number) => textInput(max).regex(/^[^\p{Cc}]*\S[^\p{Cc}]*$/u);
const words = (max: number) => textInput(max).regex(/\S/u);

const tool = <Input, Output>(entry: Parameters<typeof sessionTool<Input, Output>>[0]) =>
  sessionTool({ ...entry, area: "projects" });

/** Part of a long text, and where the next part begins. */
function textFrom(text: string, start: number) {
  const characters = Array.from(text).slice(start);
  return fitText(characters.length, (size) => ({
    text: characters.slice(0, size).join(""),
    next: size < characters.length ? start + size : null,
  }));
}

const partRow = ({
  id,
  title,
  detail,
  state,
  note,
  session,
  resolvedBy,
  turnedDownAt,
}: MarkedPart) => ({
  id,
  title,
  state,
  ...(note && { note }),
  ...(session && { session }),
  ...(resolvedBy && { resolvedBy }),
  ...(turnedDownAt !== undefined && { turnedDown: true }),
  ...(detail && { detail: cutString(detail, 1000) }),
});

const readInput = z
  .strictObject({
    view: z
      .enum(["overview", "goal", "rules", "parts", "decisions", "memory"])
      .meta({ maxLength: 9 })
      .optional(),
    file: fileName.optional(),
    offset,
  })
  .refine(({ view, file }) => file === undefined || view === "memory");

function read(
  server: Conversation,
  caller: string,
  { view = "overview", file, offset = 0 }: z.output<typeof readInput>,
) {
  const around = server.missions.around(caller);
  const { mission, folders, parts, asks, decisions, files, running, coordinates } = around;
  switch (view) {
    case "goal":
      return textFrom(givenGoal(mission) ?? noGoal, offset);
    case "rules":
      return textFrom(mission.rules, offset);
    case "parts":
      return pageFrom(parts, offset, partRow, (parts, next) => ({ parts, next }));
    case "decisions":
      return pageFrom(
        decisions,
        offset,
        ({ what, instead, undo, differs, at }) => ({ what, instead, undo, differs, at }),
        (decisions, next) => ({ decisions, next }),
      );
    case "memory": {
      if (file !== undefined) return textFrom(server.missions.file(mission.id, file).text, offset);
      return { files: files.map(({ name }) => name) };
    }
    case "overview":
      return pageFrom(
        asks,
        offset,
        ({ id, kind, text, blocks }) => ({ id, kind, text, blocks }),
        (asks, next) => ({
          title: mission.title,
          state: mission.state,
          youCoordinate: coordinates,
          endless: mission.endless,
          folders: folders.slice(0, missionLimits.folders).map(({ id, name }) => ({ id, name })),
          sessions: { running, most: mission.maxSessions },
          parts: Object.fromEntries(
            missionPartStates.map((state) => [
              state,
              parts.filter((part) => part.state === state && part.turnedDownAt === undefined)
                .length,
            ]),
          ),
          decisions: decisions.length,
          memory: files.map(({ name }) => name),
          openWithThePerson: asks,
          next,
        }),
      );
  }
}

const changedPart = z
  .strictObject({
    part: id.optional(),
    title: line(missionLimits.partTitle).optional(),
    detail: textInput(missionLimits.detail, 0).optional(),
    state: z
      .enum([...missionPartStates, "dropped"])
      .meta({ maxLength: 8 })
      .optional(),
    note: textInput(missionLimits.note, 0).optional(),
  })
  .refine(({ part, title }) => part !== undefined || title !== undefined);

function changeParts(
  server: Conversation,
  caller: string,
  { parts }: { parts: z.output<typeof changedPart>[] },
) {
  const mission = server.missions.coordinated(caller);
  const clean = (text: string) => server.scrub(caller, text);
  const result = server.missions.changeParts(mission.id, (known) =>
    parts.map(({ part, state, title, detail, note }) => {
      const id = part ?? newId();
      const old = known.get(id);
      if (part !== undefined && !old)
        throw new ActionError(errorCode.notFound, `The project has no part ${part}`);
      if (state === "dropped") {
        known.delete(id);
        return { id, state };
      }
      const next = {
        id,
        title: title === undefined ? old!.title : cutString(clean(title), missionLimits.partTitle),
        detail:
          detail === undefined
            ? (old?.detail ?? "")
            : cutString(clean(detail), missionLimits.detail),
        state: state ?? old?.state ?? "next",
        note: note === undefined ? (old?.note ?? "") : cutString(clean(note), missionLimits.note),
        updatedAt: server.clock.now(),
      };
      known.set(id, next);
      return { id, title: cutString(next.title, 60), state: next.state };
    }),
  );
  return { parts: result };
}

const startInput = z.strictObject({
  part: id,
  text: words(maxForwardedMessageLength),
  folder: session.optional(),
  worktree: z.boolean().optional(),
  baseBranch: branchName(maxBaseNameBytes).optional(),
  branch: branchName(maxBranchNameBytes).optional(),
});

const askInput = z
  .strictObject({
    close: id.optional(),
    kind: z.enum(["question", "look"]).meta({ maxLength: 8 }).optional(),
    text: words(missionLimits.ask).optional(),
    choices: z.array(line(missionLimits.choice)).min(1).max(missionLimits.choices).optional(),
    blocks: z.boolean().optional(),
    part: id.optional(),
    session: session.optional(),
    item: textInput(maxItemIdLength).optional(),
  })
  .refine(({ close, text, ...rest }) =>
    close === undefined
      ? text !== undefined
      : text === undefined && Object.values(rest).every((value) => value === undefined),
  );

function knownPart(server: Conversation, caller: string, part: string | undefined) {
  if (part === undefined) return null;
  if (!server.missions.around(caller).parts.some(({ id }) => id === part))
    throw new ActionError(errorCode.notFound, "The project has no part with that id");
  return part;
}

export const missionTools = [
  tool({
    name: "mission_read",
    title: "Read the project",
    description:
      "Read the project that this session coordinates or works in: an overview, its goal, rules, parts, decisions, or the files of its memory. Pass next as offset for more.",
    input: readInput,
    run: read,
  }),
  tool({
    name: "mission_part",
    title: "Change the parts of the project",
    description:
      "For the coordinator of a project: add parts with a title, or change parts by id. Detail says what done looks like, and note says how it stands in a few words that the person reads. The state is next, working, checking or done; dropped removes the part.",
    input: z.strictObject({ parts: z.array(changedPart).min(1).max(20) }),
    run: changeParts,
  }),
  tool({
    name: "mission_resolve",
    title: "Resolve threads or open them again",
    description:
      "For the coordinator of a project: resolve threads, which are parts with their session, when nothing is left to do in them, or with resolved false open them again. Give the ids of the parts. A turn that only waits for the answer to a question is stopped and its question closed. Nothing else is stopped, nothing is deleted, and a new message to a session opens its thread again. Refused for all of them when one still works, waits for a permission or never started. Open again what the person resolved, or bring back a suggestion that they turned down, only when they ask for it.",
    input: z.strictObject({ threads: z.array(id).min(1).max(20), resolved: z.boolean() }),
    async run(server, caller, { threads, resolved }) {
      const mission = server.missions.coordinated(caller);
      const changed = await server.missions.resolveThreads(mission.id, new Set(threads), resolved);
      return {
        threads: changed.map((thread) => ({ ...thread, title: cutString(thread.title, 60) })),
      };
    },
  }),
  tool({
    name: "mission_decide",
    title: "Write down a decision",
    description:
      "For the coordinator of a project: write down something you decided without the person. Give what, instead of what, and how to undo it, in plain words. Set differs when the person may well see it differently; they see those first.",
    input: z.strictObject({
      what: words(missionLimits.decision),
      instead: textInput(missionLimits.decision, 0).optional(),
      undo: textInput(missionLimits.decision, 0).optional(),
      differs: z.boolean(),
      part: id.optional(),
    }),
    run(server, caller, { what, instead = "", undo = "", differs, part }) {
      const mission = server.missions.coordinated(caller);
      const clean = (text: string) => cutString(server.scrub(caller, text), missionLimits.decision);
      const decision = server.missions.decide(mission.id, {
        what: clean(what),
        instead: clean(instead),
        undo: clean(undo),
        differs,
        part: knownPart(server, caller, part),
      });
      return { decision };
    },
  }),
  tool({
    name: "mission_remember",
    title: "Write the memory of the project",
    description: `For the coordinator of a project: write a whole file of its memory, or remove it with a null text. ${missionIndexFile}, the default, goes to every session of the project at its start and has at most ${missionLimits.index} characters: keep it short and name the other files in it. The person can read and change the memory.`,
    input: z.strictObject({
      file: fileName.optional(),
      text: textInput(missionLimits.file, 0).nullable(),
    }),
    run(server, caller, { file = missionIndexFile, text }) {
      const mission = server.missions.coordinated(caller);
      const clean = text && cutString(server.scrub(caller, text), missionLimits.file);
      server.missions.writeFile(mission.id, file, clean);
      return { file, characters: clean === null ? null : Array.from(clean).length };
    },
  }),
  tool({
    name: "mission_start_session",
    title: "Start a session for a part",
    description:
      "For the coordinator of a project: start a session for a part, with its task as the first message. It gets the goal, rules and memory by itself. It uses the agent and model that the person chose for the project, and at most your permissions. Refused while as many sessions run as the person allows. You are woken when it ends or needs something.",
    input: startInput,
    askFirst: true,
    async run(server, caller, { part, folder, ...input }, signal, log, started) {
      server.missions.checkMayStart(caller);
      const place = server.missions.reserve(caller, part, folder);
      let sent = false;
      try {
        const result = await startSession(
          server,
          caller,
          { ...input, ...place.worker, project: place.folder, title: place.part.title },
          signal,
          log,
          started,
          { place },
        );
        sent = "sent" in result && result.sent;
        return result;
      } finally {
        place.release(sent);
      }
    },
  }),
  tool({
    name: "mission_ask",
    title: "Ask the person of the project",
    description:
      "For the coordinator of a project: put a question for the person beside the chat, or with kind look something to look at, such as an item of a session's conversation. Give up to three choices, the best first. Set blocks only when work stands still without the answer: the person is notified. The answer comes as a message from the person. Pass close with an ask's id to take it back.",
    input: askInput,
    run(server, caller, { close, kind = "question", text, choices, blocks, part, session, item }) {
      const mission = server.missions.coordinated(caller);
      if (close !== undefined) {
        server.missions.closeAsk(mission.id, close);
        return { closed: close };
      }
      const clean = (value: string, max: number) => cutString(server.scrub(caller, value), max);
      const ask = server.missions.ask(mission.id, {
        kind,
        text: clean(text!, missionLimits.ask),
        choices: (choices ?? []).map((choice) => clean(choice, missionLimits.choice)),
        blocks: blocks ?? false,
        part: knownPart(server, caller, part),
        session: session ?? null,
        item: item ?? null,
      });
      return { ask };
    },
  }),
  tool({
    name: "mission_reached",
    title: "Say that the goal is reached",
    description:
      "For the coordinator of a project whose parts are all done: say that its goal is reached, how you checked it, and up to three things that could come next. When it is refused because the person resolved threads, look whether the goal is reached without anything missing there, and pass their part ids in checked. The person is notified. Then wait for the person.",
    input: z.strictObject({
      how: words(missionLimits.reached),
      next: z.array(words(missionLimits.ask)).max(missionLimits.choices).optional(),
      checked: z.array(id).max(missionLimits.parts).optional(),
    }),
    run(server, caller, { how, next = [], checked }) {
      const mission = server.missions.coordinated(caller);
      const clean = (value: string, max: number) => cutString(server.scrub(caller, value), max);
      server.missions.reach(
        mission.id,
        clean(how, missionLimits.reached),
        next.map((text) => clean(text, missionLimits.ask)),
        checked,
      );
      return { reached: true };
    },
  }),
  tool({
    name: "mission_tell",
    title: "Tell the coordinator",
    description:
      "For a session that works on a part of a project: send a short word to the coordinator, such as a question or a finding that others need, without ending your turn. It reads what you write last by itself.",
    input: z.strictObject({ text: words(maxReportLength) }),
    run(server, caller, { text }) {
      server.missions.tell(caller, server.scrub(caller, text));
      return { told: true };
    },
  }),
  missionFile,
];
