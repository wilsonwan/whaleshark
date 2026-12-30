import { z } from "zod";
import { agentIdSchema } from "./agent-identity.ts";
import { mebibyte } from "./attachment-limits.ts";
import { attachmentIdSchema } from "./attachments.ts";
import {
  entityIdSchema,
  linkWordSchema,
  maxProjectNameLength,
  missionColorSchema,
  maxMissionCutOff,
  missionIdSchema,
  missionNoticesSchema,
  missionThreadSchema,
  modelIdSchema,
  pullRequestSummarySchema,
  thinkingLevelIdSchema,
  threadPlaceSchema,
} from "./directory.ts";
import { fileVersionSchema } from "./files.ts";
import { boundedText, safeCount } from "./messages.ts";
import { realPathSchema } from "./paths.ts";
import { maxMissionTitleLength, missionTitleSchema } from "./names.ts";
import { permissionModeSchema } from "./permissions.ts";
import { itemIdSchema } from "./timeline.ts";
import { usageFiguresSchema } from "./usage.ts";

/**
 * A mission is what the apps call a project: a stream of work that a coordinator splits into parts
 * and gives to sessions. The protocol says `project` for a folder, so this has a name of its own.
 */
export const missionsFeature = "missions";
export const missionEditsFeature = "mission-edits";
export const missionLooksFeature = "mission-looks";
export const missionThreadsFeature = "mission-threads";
export const missionUsageFeature = "mission-usage";
export const missionThreadEditsFeature = "mission-thread-edits";
export const missionRuleChangesFeature = "mission-rule-changes";
export const missionThreadItemsFeature = "mission-thread-items";
export const missionThreadNamesFeature = "mission-thread-names";
export const missionSuggestionsFeature = "mission-suggestions";
/** A server that announces it takes, sends and applies `notify`. An app shows and changes it. */
export const missionNoticesFeature = "mission-notices";

/** A server that announces it lets the coordinator ask for a folder for one thread. */
export const missionFolderAsksFeature = "mission-folder-asks";

/** How much a mission notifies, from the most to the least. */
export const missionNoticeLevels = [
  "all",
  "coordinator-and-needs-you",
  "coordinator",
  "needs-you",
  "nothing",
] as const;
export type MissionNoticeLevel = (typeof missionNoticeLevels)[number];
export const defaultMissionNotices = "coordinator-and-needs-you";
export const missionLibraryFeature = "mission-library";
export const missionPauseFeature = "mission-pause";
export const missionLimitsFeature = "mission-limits";
/** A person makes a session a thread, and takes it out again. */
export const missionMovesFeature = "mission-moves";
/** A server that announces it keeps a memory file that is removed. An older one deletes it for good. */
export const missionKeptFilesFeature = "mission-kept-files";
/** A server that announces it takes, sends and applies `projectMessages`. An app shows and changes it. */
export const missionMessagesFeature = "mission-messages";
export const missionRestartFeature = "mission-restart";

/** An app that announces it shows something useful in a mission whose coordinator is silent. */
export const missionNamesFeature = "mission-names";

export const missionLimits = {
  title: maxMissionTitleLength,
  icon: 32,
  goal: 4000,
  rules: 8000,
  folders: 20,
  sessions: 16,
  parts: 200,
  /** The coordinator and one session for each part. */
  cutOff: maxMissionCutOff,
  /** The most threads of one page. */
  threads: 100,
  /** The most threads that one call starts. */
  starts: 20,
  /** The most threads and models of a report about usage. */
  usageThreads: 200,
  usageModels: 8,
  partTitle: 200,
  detail: 4000,
  note: 100,
  decision: 500,
  decisions: 500,
  ask: 500,
  asks: 50,
  choices: 3,
  choice: 60,
  /** The most folders of one ask, and the longest path of one in characters. */
  askFolders: 5,
  askFolder: 300,
  answer: 4000,
  report: 4000,
  reached: 4000,
  files: 20,
  file: 20_000,
  /** The memory's index goes to every session at its start, so it is kept short. */
  index: 6000,
  /** The most files and folders that a library shows, and the most bytes of these files. */
  library: 500,
  libraryFolders: 200,
  libraryBytes: 1024 * mebibyte,
  /** In characters, and in names. */
  libraryPath: 400,
  libraryDepth: 10,
  /** The most entries of one page of what was removed. */
  libraryPage: 100,
} as const;

const threadLink = /\[((?:\\.|[^[\]\\]|\[(?:\\.|[^[\]\\])*\])+)\]\(thread:([^()\s]*)\)/gsu;
const linkTitle = (title: string) => title.replace(/\\([[\]\\])/gu, "$1");

/** A text for a place that shows no Markdown: each link to a thread is only its title. */
export const withThreadTitles = (text: string) =>
  text.replace(threadLink, (_link, title: string) => linkTitle(title));

/**
 * Cuts a text that is no Markdown where the links to threads in it begin and end. The text of a
 * link is its title, and its `address` is what follows "thread:", which may be no valid id. The
 * `address` is null for the words between the links.
 */
export function threadPieces(text: string): { text: string; address: string | null }[] {
  const pieces: { text: string; address: string | null }[] = [];
  let start = 0;
  for (const { 0: link, 1: title = "", 2: address = "", index } of text.matchAll(threadLink)) {
    if (index > start) pieces.push({ text: text.slice(start, index), address: null });
    pieces.push({ text: linkTitle(title), address });
    start = index + link.length;
  }
  if (start < text.length) pieces.push({ text: text.slice(start), address: null });
  return pieces;
}

export const defaultMissionSessions = 4;
/** The file of the memory that every session starts with. */
export const missionIndexFile = "index.md";

export const defaultMissionRules = [
  "Decide by yourself and write the decision down.",
  "Ask before a release, before anything that costs money, and before anything about my accounts.",
  "Merge when the checks pass.",
  "Show me what can be seen.",
]
  .map((rule) => `- ${rule}`)
  .join("\n");

const oneLine = (max: number) => boundedText(max).refine((text) => !/\p{Cc}/u.test(text));
const freeText = (max: number) => z.string().refine((text) => Array.from(text).length <= max);

/** The agent and model of the coordinator, or of the sessions it starts. */
export const missionAgentSchema = z
  .object({
    agent: agentIdSchema,
    /** Null for the agent's default model. */
    model: modelIdSchema.nullable(),
    /** Null for the model's default level. */
    thinkingLevel: thinkingLevelIdSchema.nullable(),
  })
  .refine(({ model, thinkingLevel }) => model !== null || thinkingLevel === null);
export type MissionAgent = z.output<typeof missionAgentSchema>;

/**
 * The colours that the apps show. A server takes any other word too, and an app shows one that it
 * does not know as none.
 */
export const missionColors = [
  "grey",
  "red",
  "orange",
  "brown",
  "green",
  "teal",
  "blue",
  "purple",
  "pink",
] as const;
export type MissionColor = (typeof missionColors)[number];

const definition = z.object({
  title: missionTitleSchema,
  /** An emoji, or empty for none. One of `missionIcons` followed by U+FE0E is that line icon. */
  icon: freeText(missionLimits.icon),
  /** One of `missionColors`, or a word of a later app. Absent and empty are both none. */
  color: missionColorSchema.optional(),
  goal: boundedText(missionLimits.goal).refine((text) => /\S/u.test(text)),
  /** A mission without an end is never reached. */
  endless: z.boolean(),
  /** The ids of its projects. The coordinator works in the first. */
  folders: z.array(entityIdSchema).min(1).max(missionLimits.folders),
  coordinator: missionAgentSchema,
  worker: missionAgentSchema,
  /** The most sessions of parts that run at once. */
  maxSessions: z.int().min(1).max(missionLimits.sessions),
  /**
   * What the person wrote about how the coordinator works. The coordinator changes it only when the
   * last message of the person asks for that.
   */
  rules: freeText(missionLimits.rules),
});

/** `working` or `reached`. A later server may send another: read it as `working`. */
export const missionStateSchema = z.string().regex(/^[a-z-]{1,32}$/);

const openWord = z.string().regex(/^[a-z-]{1,32}$/);

export const missionSchema = definition.extend({
  id: missionIdSchema,
  folders: z.array(entityIdSchema).max(missionLimits.folders),
  /** Its folders that were removed from the server, which `folders` leaves out. Absent without any. */
  goneFolders: z
    .array(
      z.object({
        id: entityIdSchema,
        name: boundedText(maxProjectNameLength),
        path: realPathSchema,
      }),
    )
    .max(missionLimits.folders)
    .optional()
    .catch(undefined),
  state: missionStateSchema,
  /**
   * What the server filled in because the person gave none: `goal`, `folder`. Leave out a word you
   * do not know. Absent when there is nothing.
   */
  standIn: z.array(openWord).optional().catch(undefined),
  /**
   * How the mission began, which never changes: `waits` for the first message of the person, or
   * `begins` with a turn by itself. Read another word as `waits`. Absent when it began at once, as
   * for an app without `mission-names`.
   */
  opening: openWord.optional(),
  /** How the coordinator checked that the goal is reached, and what could come next. */
  reached: z
    .object({
      at: safeCount(),
      how: boundedText(missionLimits.reached),
      next: z.array(boundedText(missionLimits.ask)).max(missionLimits.choices),
    })
    .nullable(),
  /** The session of the coordinator, whose timeline is the chat. Null until it has a new one. */
  session: entityIdSchema.nullable(),
  /** The decisions made after this were not seen yet. */
  seenAt: safeCount(),
  /** Absent from a server without `mission-notices`. */
  notify: missionNoticesSchema.optional(),
  createdAt: safeCount(),
  updatedAt: safeCount(),
  archivedAt: safeCount().nullable(),
  /** Since when it is paused. Absent from a server without `mission-pause`. */
  pausedAt: safeCount().nullable().optional(),
  /**
   * Whether its sessions go on by themselves after a usage limit. Absent from a server without
   * `mission-limits`.
   */
  continueAfterLimit: z.boolean().optional(),
  /**
   * Whether it and other missions may write to each other, each time after a yes of the person.
   * Absent from a server without `mission-messages`.
   */
  projectMessages: z.boolean().optional(),
});
export type Mission = z.output<typeof missionSchema>;

export const missionPartStates = ["next", "working", "checking", "done"] as const;
export type MissionPartState = (typeof missionPartStates)[number];

/** Whether the stored state rules out a suggestion, even if no session remains. */
export const partHasRun = (state: string) =>
  state === "working" || state === "checking" || state === "done";

export const missionPartSchema = z.object({
  id: missionIdSchema,
  title: oneLine(missionLimits.partTitle),
  detail: freeText(missionLimits.detail),
  /** One of `missionPartStates`. A later server may send another: read it as `next`. */
  state: z.string().regex(/^[a-z-]{1,32}$/),
  /** How it stands, in a few words of the coordinator. Empty for none. */
  note: freeText(missionLimits.note),
  /** Null before it has started, when its conversation was deleted, or with `on`. */
  session: entityIdSchema.nullable(),
  /** Present once it was started on another computer of the person. */
  on: threadPlaceSchema.optional(),
  /** For a working part without a session, whether the server is making one. Older servers omit it. */
  starting: z.boolean().optional().catch(undefined),
  /** Present only when removing a folder deleted this thread's conversation. */
  deletedWithFolder: z.literal(true).optional().catch(undefined),
  pullRequests: z.array(pullRequestSummarySchema.pick({ number: true, state: true })).max(50),
  updatedAt: safeCount(),
});
export type MissionPart = z.output<typeof missionPartSchema>;

export const missionDecisionSchema = z.object({
  id: missionIdSchema,
  what: boundedText(missionLimits.decision),
  /** What was not chosen. Empty when there was nothing else. */
  instead: freeText(missionLimits.decision),
  /** How to undo it. Empty when nothing was said. */
  undo: freeText(missionLimits.decision),
  /** The person may well see it differently, and has not said yet that it can stay. */
  differs: z.boolean(),
  part: missionIdSchema.nullable(),
  at: safeCount(),
});
export type MissionDecision = z.output<typeof missionDecisionSchema>;

/** What the person allows with a yes to an ask of the kind `folder`. */
export const missionFolderAskSchema = z.object({
  /** The title of the thread that is to work there. */
  title: oneLine(missionLimits.partTitle),
  /** Whether a yes starts a new thread. Else `part` is the thread, and it gets one more folder. */
  starts: z.boolean(),
  /** The folders that fit, the best first. The person allows one of them. */
  places: z
    .array(z.object({ path: realPathSchema, git: z.boolean() }))
    .min(1)
    .max(missionLimits.askFolders),
  /** Whether the thread is to get a worktree of its own, where the folder has Git. */
  worktree: z.boolean(),
});
export type MissionFolderAsk = z.output<typeof missionFolderAskSchema>;

/** Something that the coordinator wants from the person, for as long as it is open. */
export const missionAskSchema = z.object({
  id: missionIdSchema,
  /**
   * `question`, `look` for a result to look at, or `folder` for a folder that one thread is to work
   * in. Read another as `question`, and so `folder` without the field of that name.
   */
  kind: z.string().regex(/^[a-z-]{1,32}$/),
  text: boundedText(missionLimits.ask),
  choices: z.array(oneLine(missionLimits.choice)).max(missionLimits.choices),
  /** Whether work stands still until the person answers. */
  blocks: z.boolean(),
  part: missionIdSchema.nullable(),
  /** Where to look: a session of the mission, and an item of its timeline. */
  session: entityIdSchema.nullable(),
  item: itemIdSchema.nullable(),
  at: safeCount(),
  /** Present for an ask of the kind `folder` that this version can read. */
  folder: missionFolderAskSchema.optional().catch(undefined),
});
export type MissionAsk = z.output<typeof missionAskSchema>;

export const missionFileNameSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,59}\.md$/);
export const missionFileSchema = z.object({
  name: missionFileNameSchema,
  updatedAt: safeCount(),
});

const maxLibraryName = 255;
const badInLibraryPath = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u;

const isLibraryName = (name: string) =>
  name !== "." && name !== ".." && name.trim() !== "" && Array.from(name).length <= maxLibraryName;

/**
 * Where a file or folder stands in the library of a mission: 1 to 10 names with `/` between them.
 * The server stores its NFC form, and refuses a path whose NFC form breaks these rules.
 */
export const missionLibraryPathSchema = boundedText(missionLimits.libraryPath).refine((path) => {
  const names = path.split("/");
  return (
    names.length <= missionLimits.libraryDepth &&
    names.every(isLibraryName) &&
    !badInLibraryPath.test(path)
  );
}, `expected 1 to ${missionLimits.libraryDepth} names with / between them`);

const leftOutNames: ReadonlySet<string> = new Set([
  "node_modules",
  "bower_components",
  "jspm_packages",
  "__pycache__",
  "site-packages",
  "venv",
  "Pods",
  "Thumbs.db",
  "desktop.ini",
]);

/** Whether a file is left out when a whole folder is added. The first name is the folder that was chosen. */
export function isLeftOutOfLibrary(path: string): boolean {
  return path
    .split("/")
    .slice(1)
    .some((name) => name.startsWith(".") || leftOutNames.has(name));
}

/** A file or folder that a mission keeps for all its sessions. */
export const missionLibraryEntrySchema = z.object({
  id: missionIdSchema,
  /** `file` or `folder`: an open word. Leave out one you do not know. */
  kind: linkWordSchema,
  path: missionLibraryPathSchema,
  /** In bytes. 0 for a folder. */
  size: safeCount(),
  /** For `media.read`: other bytes have another version. Null for a folder. */
  version: fileVersionSchema.nullable(),
  /** A guess to show it by, never a promise about the bytes. Null when unknown and for a folder. */
  mediaType: z.string().max(100).nullable(),
  /** The first line of a text that is not blank, cut to 200 characters. Else empty. */
  firstLine: z.string().max(400),
  pinned: z.boolean(),
  /** `person` or `agent`: an open word. */
  origin: linkWordSchema,
  /** The thread that added it, with its title now. Null for a person, for the coordinator, and when the title is not known any more. */
  thread: z.object({ id: missionIdSchema, title: boundedText(missionLimits.partTitle) }).nullable(),
  /** The session of the agent that added it. */
  session: entityIdSchema.nullable(),
  createdAt: safeCount(),
  removedAt: safeCount().nullable(),
  /** The file that took its place. */
  replacedBy: missionIdSchema.nullable(),
});
export type MissionLibraryEntry = z.output<typeof missionLibraryEntrySchema>;

const one = z.object({ id: missionIdSchema });
const libraryResult = z.object({ entry: missionLibraryEntrySchema });
const result = z.object({ mission: missionSchema });
const missionUsageFigures = usageFiguresSchema.extend({
  /** The models that did it, the one with the most tokens first. */
  models: z
    .array(
      z.object({
        agent: agentIdSchema,
        model: modelIdSchema.nullable(),
        /** What this model used. Missing from older servers. */
        tokens: usageFiguresSchema
          .pick({ input: true, output: true, cacheRead: true, cacheWrite: true })
          .optional(),
      }),
    )
    .max(missionLimits.usageModels),
});
const edits = definition
  .omit({ coordinator: true })
  .extend({
    notify: z.enum(missionNoticeLevels),
    continueAfterLimit: z.boolean(),
    projectMessages: z.boolean(),
  })
  .partial();

export const missionMethods = {
  /**
   * Makes a mission and its coordinator, which begins at once for an app without `mission-names`.
   * Left out, it has `defaultMissionSessions` and `defaultMissionRules`, and an end only with a goal.
   * Only a server with `mission-names` takes one without a goal or folders.
   */
  "missions.create": {
    params: definition
      .extend({
        goal: definition.shape.goal.optional(),
        folders: definition.shape.folders.optional(),
        endless: definition.shape.endless.optional(),
        maxSessions: definition.shape.maxSessions.optional(),
        rules: definition.shape.rules.optional(),
        /** The permission mode of the coordinator, and the most that its sessions may have. */
        mode: permissionModeSchema.optional(),
        /** How many files the app adds right after this, which only the first turn waits for. */
        files: z.int().min(1).max(missionLimits.library).optional(),
      })
      .refine(
        ({ title, goal, endless }) =>
          goal !== undefined || (endless !== false && /\S/u.test(title)),
        "a mission without a goal needs a name with a letter and has no end",
      ),
    result,
  },
  /** The agent, model and permission mode of the coordinator are changed on its session. */
  "missions.update": {
    params: edits
      .extend({ ...one.shape, ifUnchanged: edits.optional() })
      .refine(
        ({ id: _, ifUnchanged, ...changes }) =>
          Object.keys(changes).length > 0 &&
          (!ifUnchanged || Object.keys(ifUnchanged).every((key) => Object.hasOwn(changes, key))),
      ),
    result,
  },
  "missions.get": {
    params: one,
    result: z.object({
      mission: missionSchema,
      /**
       * In the order of the plan, without the suggestions that the person turned down. In a long
       * mission those at rest longest leave the plan, and `missions.threads` still has them.
       */
      parts: z.array(missionPartSchema).max(missionLimits.parts),
      /** The newest first. */
      decisions: z.array(missionDecisionSchema).max(missionLimits.decisions),
      asks: z.array(missionAskSchema).max(missionLimits.asks),
      files: z.array(missionFileSchema).max(missionLimits.files),
    }),
  },
  /**
   * Every thread of the mission, the one made last first, also those that left the plan or that the
   * directory does not hold, and those of an archived mission.
   */
  "missions.threads": {
    params: one.extend({
      /** A `next` of an earlier page. */
      before: safeCount().optional(),
      /** `missionLimits.threads` when it is left out. */
      limit: z.int().min(1).max(missionLimits.threads).optional(),
    }),
    result: z.object({
      threads: z
        .array(missionThreadSchema.extend({ id: missionIdSchema }))
        .max(missionLimits.threads),
      /** Null on the last page. */
      next: safeCount().nullable(),
    }),
  },
  /**
   * What the coordinator and each thread used, with their subagents. The tokens, turns, unpriced
   * tokens and reported costs of `coordinator`, `threads` and `others` add up to those of `totals`.
   */
  "missions.usage": {
    params: one
      .extend({
        /** Turns that ended at this time or later. Everything that is kept when it is left out. */
        since: safeCount().optional(),
        /** Turns that ended before this time. */
        until: safeCount().optional(),
        /** Only the row of this thread. */
        thread: missionIdSchema.optional(),
      })
      .refine(({ since, until }) => since === undefined || until === undefined || since < until),
    result: z.object({
      totals: usageFiguresSchema,
      /** With zeros when it used nothing. */
      coordinator: missionUsageFigures,
      /** The largest first. A thread that used nothing has no row, unless it was asked for. */
      threads: z
        .array(
          missionUsageFigures.extend({
            id: missionIdSchema,
            title: oneLine(missionLimits.partTitle),
            session: entityIdSchema.nullable(),
          }),
        )
        .max(missionLimits.usageThreads),
      /** What belongs to the project and is in no row above. Null when there is nothing. */
      others: usageFiguresSchema.nullable(),
      pricesAsOf: z.iso.date().nullable(),
      overridden: safeCount().max(200),
    }),
  },
  /**
   * Resolves a thread or opens it again, or turns down one that has not started or brings that back.
   * What is already so succeeds and changes nothing. No session is stopped, archived or deleted.
   */
  "missions.changeThread": {
    params: one
      .extend({
        /** The id of the thread, which is that of its part. */
        thread: missionIdSchema,
        /** Exactly one of this and `dismissed`. */
        resolved: z.boolean().optional(),
        dismissed: z.boolean().optional(),
      })
      .refine(({ resolved, dismissed }) => (resolved === undefined) !== (dismissed === undefined)),
    result: z.object({}),
  },
  /**
   * Starts threads that have not started, as a person's wish. Those without room wait and start by
   * themselves. One that started already, or waits already, is returned as it stands.
   */
  "missions.startThreads": {
    params: one.extend({
      threads: z
        .array(missionIdSchema)
        .min(1)
        .max(missionLimits.starts)
        .refine((threads) => new Set(threads).size === threads.length, "each thread once"),
    }),
    result: z.object({
      /** In the order asked, each with its `state` as in the entity `mission-thread`. */
      threads: z.array(one.extend({ state: linkWordSchema })).max(missionLimits.starts),
    }),
  },
  /** Changes the task of a thread that has not started. */
  "missions.changeTask": {
    params: one.extend({
      thread: missionIdSchema,
      task: boundedText(missionLimits.detail).refine((text) => /\S/u.test(text)),
      /** The task that the change was made from. Fails with `conflict` when it is another. */
      ifUnchanged: freeText(missionLimits.detail).optional(),
    }),
    result: z.object({}),
  },
  /** Makes a session of the person a thread. One that is a thread of this mission already is returned as it is. */
  "missions.addSession": {
    params: one.extend({
      session: entityIdSchema,
      /** Whether its permission mode may be lowered to one that the mission allows. */
      lowerMode: z.boolean().optional(),
    }),
    result: z.object({ thread: missionIdSchema }),
  },
  /** Takes a thread that was moved in out of the mission. Its sessions stay as they are. */
  "missions.takeOut": {
    params: one.extend({ thread: missionIdSchema }),
    result: z.object({}),
  },
  /**
   * Takes back one change that the coordinator made to the rules. One already undone succeeds. Fails
   * with `conflict` when the rules were changed again so that it cannot be taken out alone.
   */
  "missions.undoRules": { params: one.extend({ change: missionIdSchema }), result },
  /** Stops its sessions and puts it away with them, or brings it back. Nothing is deleted. */
  "missions.archive": { params: one.extend({ archived: z.boolean() }), result },
  /** Pauses a mission or lets it go on. What is already so succeeds and changes nothing else. */
  "missions.pause": { params: one.extend({ paused: z.boolean() }), result },
  /** Lets sessions go on that a pause cut off. All of them when `sessions` is left out. */
  "missions.goOn": {
    params: one.extend({
      sessions: z.array(entityIdSchema).min(1).max(missionLimits.cutOff).optional(),
    }),
    result: z.object({}),
  },
  /** Tells the coordinator the news that waits, also when the person stopped it. */
  "missions.tellNews": { params: one, result: z.object({}) },
  /** Ends the agent of the coordinator and lets it go on in the same conversation. */
  "missions.restartCoordinator": { params: one, result: z.object({}) },
  /** Closes something the coordinator asked, and tells it the answer. Without a text it only closes. */
  "missions.answer": {
    params: one
      .extend({
        ask: missionIdSchema,
        text: boundedText(missionLimits.answer).optional(),
        /** The answer to an ask with `folder`. A null path is a no. */
        folder: z
          .object({
            path: realPathSchema.nullable(),
            /** As proposed when left out. Ignored without Git and for a thread that exists. */
            worktree: z.boolean().optional(),
          })
          .optional(),
      })
      .refine(({ text, folder }) => text === undefined || folder === undefined),
    result: z.object({}),
  },
  /** Says that a decision can stay as it is. */
  "missions.keepDecision": {
    params: one.extend({ decision: missionIdSchema }),
    result: z.object({}),
  },
  /** Marks the decisions made up to `at` as seen. */
  "missions.seen": { params: one.extend({ at: safeCount() }), result: z.object({}) },
  "missions.readFile": {
    params: one.extend({ name: missionFileNameSchema }),
    result: missionFileSchema.extend({ text: freeText(missionLimits.file) }),
  },
  /** Writes a file of the memory, or removes it with a null text. */
  "missions.writeFile": {
    params: one.extend({
      name: missionFileNameSchema,
      text: freeText(missionLimits.file).nullable(),
      /** The `updatedAt` the change was made from, null for a new file. Fails with `conflict` when it is another. */
      ifUpdatedAt: safeCount().nullable().optional(),
    }),
    result: z.object({}),
  },
  /** What the library shows: every folder and file, in no promised order. */
  "missions.library": {
    params: one,
    result: z.object({
      entries: z
        .array(missionLibraryEntrySchema)
        .max(missionLimits.library + missionLimits.libraryFolders),
      /** Of the files in `entries`. */
      bytes: safeCount(),
      /** What this server allows. */
      limits: z.object({
        files: safeCount(),
        folders: safeCount(),
        bytes: safeCount(),
        fileBytes: safeCount(),
      }),
    }),
  },
  /** What can be brought back, removed last first. What went with a folder is not listed apart from it. */
  "missions.libraryRemoved": {
    params: one.extend({
      /** A `next` of an earlier page. */
      before: safeCount().optional(),
      /** `missionLimits.libraryPage` when it is left out. */
      limit: z.int().min(1).max(missionLimits.libraryPage).optional(),
    }),
    result: z.object({
      entries: z
        .array(
          missionLibraryEntrySchema.extend({
            /** For a folder, how many files come back with it. 0 for a file. */
            files: safeCount(),
          }),
        )
        .max(missionLimits.libraryPage),
      /** Null on the last page. */
      next: safeCount().nullable(),
    }),
  },
  /** Puts a stored attachment into the library. `entry` is null when `fromFolder` left it out. */
  "missions.libraryAdd": {
    params: one.extend({
      attachment: attachmentIdSchema,
      path: missionLibraryPathSchema,
      /** Whether it takes the place of a file with the same path. */
      replace: z.boolean().optional(),
      /** It is part of a folder that is added as a whole. */
      fromFolder: z.boolean().optional(),
    }),
    result: z.object({ entry: missionLibraryEntrySchema.nullable() }),
  },
  "missions.libraryFolder": {
    params: one.extend({ path: missionLibraryPathSchema }),
    result: libraryResult,
  },
  "missions.libraryPin": {
    params: one.extend({ entry: missionIdSchema, pinned: z.boolean() }),
    result: libraryResult,
  },
  /** Hides an entry, or brings it back. Nothing is deleted. */
  "missions.libraryRemove": {
    params: one.extend({
      entry: missionIdSchema,
      removed: z.boolean(),
      /** For bringing back: whether it takes the place of files that have its paths now. */
      replace: z.boolean().optional(),
    }),
    result: libraryResult,
  },
};
