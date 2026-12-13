import { browserAnnounce, browserCancel } from "./client-methods.ts";
import { setupMethods, setupEvents } from "./agent-setup.ts";
import { pullRequestMethods } from "./pull-requests.ts";
import { forgeMethods } from "./forge.ts";
import { mcpMethods } from "./mcp.ts";
import { cloneMethods, cloneEvents } from "./clones.ts";
import { boundedText } from "./messages.ts";
import { scheduleMethods } from "./schedules.ts";
import { z } from "zod";
import {
  agentsListParamsSchema,
  agentsListResultSchema,
  agentsModelsParamsSchema,
  agentsModelsResultSchema,
} from "./agents.ts";
import { attachmentsUploadParamsSchema, attachmentsUploadResultSchema } from "./attachments.ts";
import { sessionsCommandsParamsSchema, sessionsCommandsResultSchema } from "./commands.ts";
import {
  dictationAudioParamsSchema,
  dictationAudioResultSchema,
  dictationBeginParamsSchema,
  dictationBeginResultSchema,
  dictationCancelDownloadParamsSchema,
  dictationCancelDownloadResultSchema,
  dictationCancelParamsSchema,
  dictationCancelResultSchema,
  dictationChangedSchema,
  dictationConfigureParamsSchema,
  dictationConfigureResultSchema,
  dictationConsentParamsSchema,
  dictationNoticeSchema,
  dictationRemoveKeyParamsSchema,
  dictationSetKeyParamsSchema,
  dictationDeleteModelParamsSchema,
  dictationDeleteModelResultSchema,
  dictationDownloadParamsSchema,
  dictationDownloadResultSchema,
  dictationEndedSchema,
  dictationFinishParamsSchema,
  dictationFinishResultSchema,
  dictationPreviewSchema,
  dictationResetGpuParamsSchema,
  dictationResetGpuResultSchema,
  dictationSubscribeParamsSchema,
  dictationSubscribeResultSchema,
  dictationTextSchema,
  dictationWordListChangedSchema,
  wordListMethods,
} from "./dictation.ts";
import {
  directoryChangedSchema,
  directorySubscribeParamsSchema,
  directorySubscribeResultSchema,
} from "./directory.ts";
import { notificationsSubscribeResultSchema, notificationsSentSchema } from "./notifications.ts";
import {
  filesListParamsSchema,
  filesListResultSchema,
  filesReadParamsSchema,
  filesReadResultSchema,
  filesFindParamsSchema,
  filesFindResultSchema,
  filesSearchParamsSchema,
  filesSearchResultSchema,
} from "./files.ts";
import { foldersListParamsSchema, foldersListResultSchema } from "./folders.ts";
import {
  gitCommitParamsSchema,
  gitCommitResultSchema,
  gitDiffParamsSchema,
  gitDiffResultSchema,
  gitPathsParamsSchema,
  gitPullResultSchema,
  gitPushResultSchema,
  gitStatusParamsSchema,
  gitStatusResultSchema,
  gitTargetParamsSchema,
  gitWriteResultSchema,
} from "./git.ts";
import {
  pagesListParamsSchema,
  pagesListResultSchema,
  pagesReadParamsSchema,
  pagesReadResultSchema,
} from "./pages.ts";
import {
  projectsAddParamsSchema,
  projectsAddResultSchema,
  projectsRenameParamsSchema,
  projectsRenameResultSchema,
  projectsSetTrustParamsSchema,
  projectsSetTrustResultSchema,
} from "./projects.ts";
import {
  sessionsAnswerParamsSchema,
  sessionsAnswerResultSchema,
  sessionsArchiveParamsSchema,
  sessionsArchiveResultSchema,
  sessionsArchivedParamsSchema,
  sessionsArchivedResultSchema,
  sessionsCompactParamsSchema,
  sessionsCompactResultSchema,
  sessionsGetParamsSchema,
  sessionsGetResultSchema,
  sessionsMarkReadParamsSchema,
  sessionsMarkReadResultSchema,
  sessionsMarkUnreadParamsSchema,
  sessionsMarkUnreadResultSchema,
  sessionsPinParamsSchema,
  sessionsPinResultSchema,
  sessionsQueueParamsSchema,
  sessionsQueueResultSchema,
  sessionsRenameParamsSchema,
  sessionsRenameResultSchema,
  sessionsSendParamsSchema,
  sessionsSendResultSchema,
  moveToWorktreeResultSchema,
  sessionsSwitchAgentParamsSchema,
  sessionsSwitchAgentResultSchema,
  sessionsSetModeParamsSchema,
  sessionsSetModeResultSchema,
  sessionsSetModelParamsSchema,
  sessionsSetModelResultSchema,
  sessionsSnoozeParamsSchema,
  sessionsSnoozeResultSchema,
  sessionsStartParamsSchema,
  sessionsStartResultSchema,
  sessionsStopParamsSchema,
  sessionsStopResultSchema,
  sessionsStopSubagentParamsSchema,
  sessionsStopSubagentResultSchema,
  sessionsUnqueueParamsSchema,
  sessionsUnqueueResultSchema,
  timelineFetchParamsSchema,
  timelineFetchResultSchema,
} from "./sessions.ts";
import { settingsUpdateParamsSchema, settingsUpdateResultSchema } from "./settings.ts";
import {
  agentLimitsSchema,
  usageLimitsParamsSchema,
  usageLimitsResultSchema,
  usageSpendResetParamsSchema,
} from "./limits.ts";
import { usageReportParamsSchema, usageReportResultSchema } from "./usage.ts";
import {
  projectsSetWorktreeSettingsParamsSchema,
  projectsSetWorktreeSettingsResultSchema,
  sessionsWorktreeParamsSchema,
  sessionsWorktreeResultSchema,
  worktreesBasesParamsSchema,
  worktreesBasesResultSchema,
  moveToWorktreeParamsSchema,
  worktreesCheckParamsSchema,
  worktreesCheckResultSchema,
  worktreesRemoveParamsSchema,
  worktreesRemoveResultSchema,
  worktreesCleanupPlanResultSchema,
  worktreesCleanUpParamsSchema,
  worktreesCleanUpResultSchema,
} from "./worktrees.ts";
import {
  terminalsAttachParamsSchema,
  terminalsAttachResultSchema,
  terminalsChangedSchema,
  terminalsCloseParamsSchema,
  terminalsCloseResultSchema,
  terminalsCreateParamsSchema,
  terminalsCreateResultSchema,
  terminalsDetachParamsSchema,
  terminalsDetachResultSchema,
  terminalsInputParamsSchema,
  terminalsInputResultSchema,
  terminalsListParamsSchema,
  terminalsListResultSchema,
  terminalsRemovedSchema,
  terminalsResizeParamsSchema,
  terminalsResizeResultSchema,
  terminalsResyncSchema,
} from "./terminals.ts";
import {
  timelineChangedSchema,
  timelineSubscribeParamsSchema,
  timelineSubscribeResultSchema,
  timelineUnsubscribeParamsSchema,
  timelineUnsubscribeResultSchema,
} from "./timeline-sync.ts";

/** One entry of the method table: the schema of the method's params and of its result. */
export interface MethodSpec {
  params: z.ZodType<Record<string, unknown>>;
  result: z.ZodType<Record<string, unknown>>;
}

/**
 * The method table: the only place a method is declared. A server answers exactly these methods,
 * and a client checks each result against its entry. A later version adds a method by adding an
 * entry here and a handler in the server. Objects drop the fields they do not know.
 */
export const methods = {
  "browser.announce": browserAnnounce,
  ...mcpMethods,
  /** Checks that the connection is alive and that the server answers. */
  ping: { params: z.object({}), result: z.object({}) },
  ...setupMethods,
  ...cloneMethods,
  /** Lists the agents the server offers, and whether each can start a session now. */
  "agents.list": { params: agentsListParamsSchema, result: agentsListResultSchema },
  /** Lists the models an agent offers, each with its thinking levels. */
  "agents.models": { params: agentsModelsParamsSchema, result: agentsModelsResultSchema },
  /**
   * Gives a snapshot of the directory, or what changed since the client's cursor, and starts
   * sending every later change as a `directory.changed` event.
   */
  "directory.subscribe": {
    params: directorySubscribeParamsSchema,
    result: directorySubscribeResultSchema,
  },
  "notifications.subscribe": { params: z.object({}), result: notificationsSubscribeResultSchema },
  /** Lists the folders inside one folder of the server's machine, for the folder browser. */
  "folders.list": { params: foldersListParamsSchema, result: foldersListResultSchema },
  /** Adds a folder as a project. */
  "projects.add": { params: projectsAddParamsSchema, result: projectsAddResultSchema },
  /** Changes a project's name. */
  "projects.rename": { params: projectsRenameParamsSchema, result: projectsRenameResultSchema },
  /** Changes whether a project's folder may run its own agent settings. */
  "projects.setTrust": {
    params: projectsSetTrustParamsSchema,
    result: projectsSetTrustResultSchema,
  },
  /** Changes the machine's default settings. */
  "settings.update": { params: settingsUpdateParamsSchema, result: settingsUpdateResultSchema },
  "usage.limits": { params: usageLimitsParamsSchema, result: usageLimitsResultSchema },
  "usage.spendReset": { params: usageSpendResetParamsSchema, result: agentLimitsSchema },
  "usage.report": { params: usageReportParamsSchema, result: usageReportResultSchema },
  /** Starts a session in a project, with an agent. It starts no process. */
  "sessions.start": { params: sessionsStartParamsSchema, result: sessionsStartResultSchema },
  /** Sends a message to a session, which starts a turn. */
  "sessions.send": { params: sessionsSendParamsSchema, result: sessionsSendResultSchema },
  "sessions.switchAgent": {
    params: sessionsSwitchAgentParamsSchema,
    result: sessionsSwitchAgentResultSchema,
  },
  /** Switches a session to another permission mode its agent offers. */
  "sessions.setMode": { params: sessionsSetModeParamsSchema, result: sessionsSetModeResultSchema },
  /** Switches a session's model and thinking level together. */
  "sessions.setModel": {
    params: sessionsSetModelParamsSchema,
    result: sessionsSetModelResultSchema,
  },
  /** Starts a turn in which the agent compacts the session's conversation. */
  "sessions.compact": { params: sessionsCompactParamsSchema, result: sessionsCompactResultSchema },
  /** Gives the slash commands a session's agent reported last. */
  "sessions.commands": {
    params: sessionsCommandsParamsSchema,
    result: sessionsCommandsResultSchema,
  },
  /** Answers a session's open request, or dismisses its questions. */
  "sessions.answer": { params: sessionsAnswerParamsSchema, result: sessionsAnswerResultSchema },
  /** Stops a session's running turn. */
  "sessions.stop": { params: sessionsStopParamsSchema, result: sessionsStopResultSchema },
  "sessions.stopSubagent": {
    params: sessionsStopSubagentParamsSchema,
    result: sessionsStopSubagentResultSchema,
  },
  /** Reads a session's follow-up queue. */
  "sessions.queue": { params: sessionsQueueParamsSchema, result: sessionsQueueResultSchema },
  /** Removes a follow-up from a session's queue. */
  "sessions.unqueue": { params: sessionsUnqueueParamsSchema, result: sessionsUnqueueResultSchema },
  /** Sets a session's title, as the user's own. */
  "sessions.rename": { params: sessionsRenameParamsSchema, result: sessionsRenameResultSchema },
  /** Pins or unpins a session. */
  "sessions.pin": { params: sessionsPinParamsSchema, result: sessionsPinResultSchema },
  /** Snoozes a session until a time, or wakes it. */
  "sessions.snooze": { params: sessionsSnoozeParamsSchema, result: sessionsSnoozeResultSchema },
  /** Archives or unarchives a session. */
  "sessions.archive": { params: sessionsArchiveParamsSchema, result: sessionsArchiveResultSchema },
  /** Marks a session read, or read up to the timeline `seq` the client has shown. */
  "sessions.markRead": {
    params: sessionsMarkReadParamsSchema,
    result: sessionsMarkReadResultSchema,
  },
  /** Marks a session unread, as the user's own mark. */
  "sessions.markUnread": {
    params: sessionsMarkUnreadParamsSchema,
    result: sessionsMarkUnreadResultSchema,
  },
  /** Lists the archived sessions, newest archived first, a page at a time, and finds them by words. */
  "sessions.archived": {
    params: sessionsArchivedParamsSchema,
    result: sessionsArchivedResultSchema,
  },
  /** Reads sessions by id, archived or not. */
  "sessions.get": { params: sessionsGetParamsSchema, result: sessionsGetResultSchema },
  /** Reads a page of a session's timeline. */
  "timeline.fetch": { params: timelineFetchParamsSchema, result: timelineFetchResultSchema },
  "pages.list": { params: pagesListParamsSchema, result: pagesListResultSchema },
  "pages.read": { params: pagesReadParamsSchema, result: pagesReadResultSchema },
  /**
   * Gives a session's newest page, or what changed since the client's cursor, and starts sending
   * every later version of its items as a `timeline.changed` event.
   */
  "timeline.subscribe": {
    params: timelineSubscribeParamsSchema,
    result: timelineSubscribeResultSchema,
  },
  /** Ends the connection's subscription to a session's timeline. */
  "timeline.unsubscribe": {
    params: timelineUnsubscribeParamsSchema,
    result: timelineUnsubscribeResultSchema,
  },
  /** Reads where a project's or a session's working folder stands in Git. */
  "git.status": { params: gitStatusParamsSchema, result: gitStatusResultSchema },
  /** Reads the staged or unstaged diff of one file of a working folder. */
  "git.diff": { params: gitDiffParamsSchema, result: gitDiffResultSchema },
  /** Stages paths of a working folder's repository, or every change in it. */
  "git.stage": { params: gitPathsParamsSchema, result: gitWriteResultSchema },
  /** Returns staged paths, or every staged path, to what the HEAD holds. */
  "git.unstage": { params: gitPathsParamsSchema, result: gitWriteResultSchema },
  /** Commits what is staged with the user's message. */
  "git.commit": { params: gitCommitParamsSchema, result: gitCommitResultSchema },
  /** Fetches from the current branch's remote. */
  "git.fetch": { params: gitTargetParamsSchema, result: gitWriteResultSchema },
  /** Fast-forwards the current branch to its upstream. */
  "git.pull": { params: gitTargetParamsSchema, result: gitPullResultSchema },
  /** Pushes the current branch to the branch of the same name on its remote. */
  "git.push": { params: gitTargetParamsSchema, result: gitPushResultSchema },
  ...pullRequestMethods,
  ...forgeMethods,
  "forge.account": {
    params: z.object({ forge: z.literal("github"), refresh: z.boolean().optional() }),
    result: z.discriminatedUnion("state", [
      z.object({ state: z.literal("signed-in"), login: boundedText(39) }),
      z.object({ state: z.literal("signed-out"), message: boundedText(500) }),
      z.object({ state: z.literal("unavailable"), message: boundedText(500) }),
    ]),
  },
  /** Lists one folder of a project's or a session's working folder. */
  "files.list": { params: filesListParamsSchema, result: filesListResultSchema },
  /** Reads a page of one file of a project's or a session's working folder. */
  "files.read": { params: filesReadParamsSchema, result: filesReadResultSchema },
  /**
   * Searches the text of the files below a folder of a project's or a session's working folder.
   * A newer search on the same connection ends this one with `superseded`.
   */
  "files.search": { params: filesSearchParamsSchema, result: filesSearchResultSchema },
  /** Finds the files of a working folder whose paths match what the user typed. */
  "files.find": { params: filesFindParamsSchema, result: filesFindResultSchema },
  ...wordListMethods,
  /** Gives the dictation state, and starts sending each later one as a `dictation.changed` event. */
  "dictation.subscribe": {
    params: dictationSubscribeParamsSchema,
    result: dictationSubscribeResultSchema,
  },
  /** Chooses the dictation model, the device, or both. */
  "dictation.configure": {
    params: dictationConfigureParamsSchema,
    result: dictationConfigureResultSchema,
  },
  "dictation.setKey": { params: dictationSetKeyParamsSchema, result: z.object({}) },
  "dictation.removeKey": { params: dictationRemoveKeyParamsSchema, result: z.object({}) },
  "dictation.consent": { params: dictationConsentParamsSchema, result: z.object({}) },
  /** Starts downloading a model, and the voice detection file with the first one. */
  "dictation.download": {
    params: dictationDownloadParamsSchema,
    result: dictationDownloadResultSchema,
  },
  /** Stops a model's download and deletes what it received. */
  "dictation.cancelDownload": {
    params: dictationCancelDownloadParamsSchema,
    result: dictationCancelDownloadResultSchema,
  },
  /** Deletes a downloaded model's file. */
  "dictation.deleteModel": {
    params: dictationDeleteModelParamsSchema,
    result: dictationDeleteModelResultSchema,
  },
  /** Forgets a remembered GPU failure, so that the next load tries the GPU again. */
  "dictation.resetGpu": {
    params: dictationResetGpuParamsSchema,
    result: dictationResetGpuResultSchema,
  },
  /**
   * Begins a dictation, at most one on the machine, and gives its id at once, before the model
   * is loaded. Its events go to this connection only.
   */
  "dictation.begin": {
    params: dictationBeginParamsSchema,
    result: dictationBeginResultSchema,
  },
  /** Gives the next chunk of audio, once the server holds it. */
  "dictation.audio": {
    params: dictationAudioParamsSchema,
    result: dictationAudioResultSchema,
  },
  /** Takes no more audio. The last text and `dictation.ended` follow as events. */
  "dictation.finish": {
    params: dictationFinishParamsSchema,
    result: dictationFinishResultSchema,
  },
  /** Stops the dictation and drops its audio. `dictation.ended` follows as an event. */
  "dictation.cancel": {
    params: dictationCancelParamsSchema,
    result: dictationCancelResultSchema,
  },
  /** Lists the bases a project's new worktree can start from, and the project's worktree defaults. */
  "worktrees.bases": { params: worktreesBasesParamsSchema, result: worktreesBasesResultSchema },
  "projects.setWorktreeSettings": {
    params: projectsSetWorktreeSettingsParamsSchema,
    result: projectsSetWorktreeSettingsResultSchema,
  },
  "sessions.moveToWorktree": {
    params: moveToWorktreeParamsSchema,
    result: moveToWorktreeResultSchema,
  },
  "sessions.worktree": {
    params: sessionsWorktreeParamsSchema,
    result: sessionsWorktreeResultSchema,
  },
  /** Checks what removing a session's worktree would lose, with a fingerprint for the removal. */
  "worktrees.check": { params: worktreesCheckParamsSchema, result: worktreesCheckResultSchema },
  /** Removes a session's worktree when it is as a recent check found it. The session stays. */
  "worktrees.remove": { params: worktreesRemoveParamsSchema, result: worktreesRemoveResultSchema },
  "worktrees.cleanupPlan": { params: z.object({}), result: worktreesCleanupPlanResultSchema },
  "worktrees.cleanUp": {
    params: worktreesCleanUpParamsSchema,
    result: worktreesCleanUpResultSchema,
  },
  /** Lists the terminals, and with `watch` starts sending each later change as an event. */
  "terminals.list": { params: terminalsListParamsSchema, result: terminalsListResultSchema },
  /** Starts a terminal for a project or a session. */
  "terminals.create": { params: terminalsCreateParamsSchema, result: terminalsCreateResultSchema },
  /** Registers a transfer for a terminal: its snapshot, then its output, come as data frames. */
  "terminals.attach": { params: terminalsAttachParamsSchema, result: terminalsAttachResultSchema },
  /** Ends a transfer. */
  "terminals.detach": { params: terminalsDetachParamsSchema, result: terminalsDetachResultSchema },
  /** Types text into a terminal. */
  "terminals.input": { params: terminalsInputParamsSchema, result: terminalsInputResultSchema },
  /** Changes a terminal's size. */
  "terminals.resize": { params: terminalsResizeParamsSchema, result: terminalsResizeResultSchema },
  /** Hangs up a terminal's shell and removes the terminal. */
  "terminals.close": { params: terminalsCloseParamsSchema, result: terminalsCloseResultSchema },
  /**
   * Uploads an attachment: its bytes follow the request in data frames of its transfer, and the
   * reply comes once they are all stored.
   */
  "attachments.upload": {
    params: attachmentsUploadParamsSchema,
    result: attachmentsUploadResultSchema,
  },
  ...scheduleMethods,
} as const satisfies Record<string, MethodSpec>;

export type MethodName = keyof typeof methods;

/** What a caller passes as a method's params. */
export type Params<M extends MethodName> = z.input<(typeof methods)[M]["params"]>;

/** A method's params, as parsed by its schema: what a server's handler is given. */
export type ParsedParams<M extends MethodName> = z.output<(typeof methods)[M]["params"]>;

/** A method's result, as parsed by its schema. */
export type Result<M extends MethodName> = z.output<(typeof methods)[M]["result"]>;

export function isMethodName(name: string): name is MethodName {
  return Object.hasOwn(methods, name);
}

/** One entry of the event table: the schema of the event's data. */
export interface EventSpec {
  data: z.ZodType<Record<string, unknown>>;
}

/**
 * The event table: the only place an event is declared. A client checks each event's data against
 * its entry, and ignores an event that is not here. A later version adds an event by adding an
 * entry.
 */
export const events = {
  "browser.cancel": browserCancel,
  ...setupEvents,
  ...cloneEvents,
  /** One or more changes to the directory, sent to a connection that subscribed to it. */
  "directory.changed": { data: directoryChangedSchema },
  "notifications.sent": { data: notificationsSentSchema },
  /** New versions of a session's items, sent to a connection that subscribed to its timeline. */
  "timeline.changed": { data: timelineChangedSchema },
  "dictation.wordListChanged": { data: dictationWordListChangedSchema },
  /** The whole dictation state, sent to a connection that subscribed to it after each change. */
  "dictation.changed": { data: dictationChangedSchema },
  /** The text of one piece of a dictation, sent to the connection that began it, in piece order. */
  "dictation.text": { data: dictationTextSchema },
  "dictation.revised": { data: dictationTextSchema },
  /** Live text of the piece being recorded. It is never inserted, and the piece's text replaces it. */
  "dictation.preview": { data: dictationPreviewSchema },
  "dictation.notice": { data: dictationNoticeSchema },
  /** The last event of a dictation. */
  "dictation.ended": { data: dictationEndedSchema },
  /** A terminal's new state, sent to a connection that listed terminals with `watch`. */
  "terminals.changed": { data: terminalsChangedSchema },
  /** A terminal's id after it was closed, sent to a connection that listed with `watch`. */
  "terminals.removed": { data: terminalsRemovedSchema },
  /** A transfer fell behind: a new snapshot and the output after it follow. */
  "terminals.resync": { data: terminalsResyncSchema },
} as const satisfies Record<string, EventSpec>;

export type EventName = keyof typeof events;

/** An event's data, as parsed by its schema. */
export type EventData<N extends EventName> = z.output<(typeof events)[N]["data"]>;

/** The schema of an event's data, or undefined for an event this version does not know. */
export function eventDataSchema(name: string): z.ZodType<Record<string, unknown>> | undefined {
  const table: Readonly<Record<string, EventSpec>> = events;
  return Object.hasOwn(table, name) ? table[name]?.data : undefined;
}
