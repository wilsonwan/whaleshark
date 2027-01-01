import { folderApprovalMethods } from "./folder-approvals.ts";
import { acpAuthentication, acpOptionsSchema } from "./custom-acp.ts";
import { customAcpMethods } from "./custom-acp.ts";
import { webhookMethods } from "./webhooks.ts";
import { sessionMoveMethods } from "./session-move-methods.ts";
import { mediaMethods } from "./media.ts";
import { browserEndFilm, browserFilmEnded } from "./browser-film.ts";
import { browserAnnounce, browserCancel, browserRelease } from "./client-methods.ts";
import { setupMethods, setupEvents } from "./agent-setup.ts";
import { forgeSignInEvents, forgeSignInMethods } from "./forge-sign-in.ts";
import { gitHubRepositoryMethods } from "./github-repositories.ts";
import { imageMethods } from "./images.ts";
import { portMethods } from "./ports.ts";
import { buildMethods } from "./build-files.ts";
import { proofMethods } from "./proof-video.ts";
import { deviceToolsMethods } from "./device-tools.ts";
import { deviceEvents, deviceMethods } from "./devices.ts";
import { computerUseMethods } from "./computer-use.ts";
import { diagnosticsMethods } from "./diagnostics.ts";
import { recordMethods } from "./record.ts";
import { customLimitMethods } from "./custom-limits.ts";
import { recordReceiverMethods } from "./record-receiver.ts";
import { linkMethods } from "./links.ts";
import { pullRequestMethods } from "./pull-requests.ts";
import { forgeMethods } from "./forge.ts";
import { favoritesMethods } from "./favorites.ts";
import { readAloudEvents, readAloudMethods } from "./read-aloud.ts";
import { speechRecommendationMethods } from "./speech-recommendation.ts";
import { envNameSchema, mcpMethods } from "./mcp.ts";
import { launchMethods } from "./agent-launch.ts";
import { agentVariableMethods } from "./agent-variables.ts";
import { accessEvents, accessMethods } from "./access.ts";
import { computersEvents, computersMethods } from "./computers.ts";
import { guestEvents, guestMethods } from "./guests.ts";
import { computerLinksEvents, computerLinksMethods } from "./computer-links.ts";
import { hubEvents, hubMethods } from "./hub.ts";
import { phoneEvents, phoneMethods } from "./phones.ts";
import { projectChoicesMethods } from "./project-choices.ts";
import { projectPlacesMethods } from "./project-places.ts";
import { sharedProjectMethods } from "./shared-projects.ts";
import { cloneMethods, cloneEvents } from "./clones.ts";
import { boundedText } from "./messages.ts";
import { sessionsSearchParamsSchema, sessionsSearchResultSchema } from "./session-search.ts";
import { goingBackMethods } from "./going-back.ts";
import { sideChatEvents, sideChatMethods } from "./side-chats.ts";
import { serverActivityMethods } from "./server-activity.ts";
import { missionMethods } from "./missions.ts";
import { scheduleMethods } from "./schedules.ts";
import { agentIdSchema, entityIdSchema, modelIdSchema } from "./directory.ts";
import { realPathSchema } from "./paths.ts";
import { z } from "zod";
import {
  agentsListParamsSchema,
  agentsListResultSchema,
  agentsModelsParamsSchema,
  agentsModelsResultSchema,
  copilotAgentsResultSchema,
} from "./agents.ts";
import {
  attachmentsReadParamsSchema,
  attachmentsReadResultSchema,
  attachmentsUploadParamsSchema,
  attachmentsUploadResultSchema,
} from "./attachments.ts";
import {
  sessionsCommandsParamsSchema,
  sessionsCommandsResultSchema,
  skillsListParamsSchema,
  skillsListResultSchema,
  skillsReadParamsSchema,
  skillsReadResultSchema,
} from "./commands.ts";
import {
  cloudKeySchema,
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
  dictationUnloadParamsSchema,
  dictationResetGpuResultSchema,
  dictationUnloadResultSchema,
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
  filesReadLinkedParamsSchema,
  filesLocateParamsSchema,
  filesLocateResultSchema,
  filesSearchParamsSchema,
  filesSearchResultSchema,
} from "./files.ts";
import { foldersListParamsSchema, foldersListResultSchema, gitFolderMethods } from "./folders.ts";
import {
  gitCommitParamsSchema,
  gitCommitResultSchema,
  gitDiffParamsSchema,
  gitTurnChangesParamsSchema,
  gitTurnChangesResultSchema,
  gitTurnDiffParamsSchema,
  gitDiffResultSchema,
  gitCommitsParamsSchema,
  gitWhitespaceOnlyParamsSchema,
  gitWhitespaceOnlyResultSchema,
  gitCommitsResultSchema,
  gitBaseFilesParamsSchema,
  gitBaseFilesResultSchema,
  gitPathsParamsSchema,
  gitPullResultSchema,
  gitPushParamsSchema,
  gitPushResultSchema,
  gitStatusParamsSchema,
  gitStatusResultSchema,
  gitBranchesParamsSchema,
  gitBranchesResultSchema,
  gitSwitchBranchParamsSchema,
  gitCreateBranchParamsSchema,
  gitStartBranchParamsSchema,
  gitStartBranchResultSchema,
  gitTargetSchema,
  gitTargetParamsSchema,
  gitStopParamsSchema,
  gitWriteMessageParamsSchema,
  gitWriteMessageResultSchema,
  gitWriteResultSchema,
} from "./git.ts";
import {
  pagesListParamsSchema,
  pagesListResultSchema,
  pagesReadParamsSchema,
  pagesReadResultSchema,
  pagesRestoreParamsSchema,
  pagesRestoreResultSchema,
} from "./pages.ts";
import {
  projectsAddParamsSchema,
  projectsAddResultSchema,
  projectsIconParamsSchema,
  projectsIconResultSchema,
  projectsRenameParamsSchema,
  projectsRenameResultSchema,
  projectsSetArchivedParamsSchema,
  projectsSetTrustParamsSchema,
  projectsSetTrustResultSchema,
  projectCreationMethods,
  projectRemovalMethods,
  projectVariableMethods,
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
  sessionsEditQueuedParamsSchema,
  sessionsEditQueuedResultSchema,
  sessionsMoveQueuedParamsSchema,
  sessionsMoveQueuedResultSchema,
  sessionsRestoreQueuedParamsSchema,
  sessionsRestoreQueuedResultSchema,
  sessionsSendQueuedParamsSchema,
  sessionsSendQueuedResultSchema,
  sessionsGetParamsSchema,
  sessionsGetResultSchema,
  sessionsMarkReadParamsSchema,
  sessionsMarkReadResultSchema,
  oneSessionSchema,
  privateFilesResultSchema,
  sessionsDeleteParamsSchema,
  sessionsDeleteResultSchema,
  sessionsMarkUnreadParamsSchema,
  sessionsMarkUnreadResultSchema,
  sessionsUnsentParamsSchema,
  sessionsUnsentResultSchema,
  sessionsSetAutoArchiveParamsSchema,
  sessionsPreviewArchiveParamsSchema,
  sessionsPreviewArchiveResultSchema,
  sessionsPinParamsSchema,
  sessionsPinResultSchema,
  sessionsKeepParamsSchema,
  sessionsKeepResultSchema,
  sessionsQueueParamsSchema,
  sessionsQueueResultSchema,
  sessionsSuggestNameParamsSchema,
  sessionsSuggestNameResultSchema,
  sessionsRenameParamsSchema,
  sessionsRenameResultSchema,
  sessionsSendParamsSchema,
  sessionsSendWithSecretsParamsSchema,
  sessionsSendResultSchema,
  moveToWorktreeResultSchema,
  sessionsSwitchAgentParamsSchema,
  sessionsSwitchAgentResultSchema,
  sessionsSetModeParamsSchema,
  sessionsSetModeResultSchema,
  sessionsSetModelParamsSchema,
  sessionsSetModelResultSchema,
  sessionsGoOnParamsSchema,
  sessionsGoOnResultSchema,
  sessionsSnoozeParamsSchema,
  sessionsSnoozeResultSchema,
  sessionTitleSchema,
  startComparisonSchema,
  comparisonResultSchema,
  sessionsStartParamsSchema,
  sessionsStartResultSchema,
  sessionsStopParamsSchema,
  sessionsStopResultSchema,
  sessionsStopBackgroundParamsSchema,
  sessionsStopBackgroundResultSchema,
  sessionsStopSubagentParamsSchema,
  sessionsStopSubagentResultSchema,
  sessionsUnqueueParamsSchema,
  sessionsUnqueueResultSchema,
  timelineEditsParamsSchema,
  timelineEditsResultSchema,
  timelineFindParamsSchema,
  timelineFindResultSchema,
  timelineFetchParamsSchema,
  timelineFetchResultSchema,
} from "./sessions.ts";
import { savedSettingsEvents, savedSettingsMethods } from "./settings-sync.ts";
import {
  settingsFollowParamsSchema,
  settingsUpdateParamsSchema,
  settingsUpdateResultSchema,
} from "./settings.ts";
import { titleEndpointSchema, titleModelSchema } from "./title-api.ts";
import {
  agentLimitsSchema,
  usageLimitsParamsSchema,
  usageLimitsResultSchema,
  usageSpendResetParamsSchema,
} from "./limits.ts";
import {
  usageReportParamsSchema,
  usageReportResultSchema,
  usageSourcesParamsSchema,
  usageSourcesResultSchema,
} from "./usage.ts";
import {
  projectsSetWorktreeSettingsParamsSchema,
  projectsSetWorktreeSettingsResultSchema,
  sessionsWorktreeParamsSchema,
  sessionsWorktreeResultSchema,
  sessionsWorktreeSetupResultSchema,
  setupAfterCleanupSchema,
  worktreesCleanCachesParamsSchema,
  worktreesCleanCachesResultSchema,
  worktreeSetupActionSchema,
  worktreesPrepareParamsSchema,
  worktreesPrepareResultSchema,
  worktreesReleaseParamsSchema,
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
  terminalsReadParamsSchema,
  terminalsReadResultSchema,
  terminalsRemovedSchema,
  terminalsResizeParamsSchema,
  terminalsResizeResultSchema,
  terminalsResyncSchema,
  terminalsOpenPageSchema,
} from "./terminals.ts";
import {
  timelineChangedSchema,
  timelineSubscribeParamsSchema,
  timelineSubscribeResultSchema,
  timelineUnsubscribeParamsSchema,
  timelineUnsubscribeResultSchema,
} from "./timeline-sync.ts";

export interface MethodSpec {
  params: z.ZodType<Record<string, unknown>>;
  result: z.ZodType<Record<string, unknown>>;
}

/**
 * A client checks each result against its entry.
 * Objects drop the fields they do not know.
 */
export const methods = {
  "browser.announce": browserAnnounce,
  "browser.filmEnded": browserFilmEnded,
  ...mcpMethods,
  ...launchMethods,
  ...agentVariableMethods,
  ...folderApprovalMethods,
  ...customAcpMethods,
  "agents.acpOffers": {
    params: z.strictObject({
      agent: agentIdSchema,
      target: gitTargetSchema.optional(),
      model: modelIdSchema.nullable().optional(),
    }),
    result: sessionsCommandsResultSchema.extend({
      options: z.array(
        acpAuthentication.extend({
          description: z.string().optional(),
          currentValue: acpOptionsSchema.element.shape.value,
          choices: z.array(
            z.object({
              value: acpOptionsSchema.element.shape.value,
              name: z.string(),
              description: z.string().optional(),
              group: z.string().optional(),
            }),
          ),
        }),
      ),
      auth: z.array(
        acpAuthentication.extend({
          kind: z.enum(["agent", "terminal", "environment"]),
          variables: z.array(envNameSchema).optional(),
        }),
      ),
    }),
  },
  ...projectVariableMethods,
  ...projectRemovalMethods,
  ...favoritesMethods,
  ...savedSettingsMethods,
  ...readAloudMethods,
  ...speechRecommendationMethods,
  ping: { params: z.object({}), result: z.object({}) },
  ...setupMethods,
  ...cloneMethods,
  ...sharedProjectMethods,
  ...projectChoicesMethods,
  ...projectPlacesMethods,
  ...projectCreationMethods,
  ...gitFolderMethods,
  ...serverActivityMethods,
  ...phoneMethods,
  ...computersMethods,
  ...accessMethods,
  ...hubMethods,
  ...computerLinksMethods,
  ...guestMethods,
  ...deviceMethods,
  ...buildMethods,
  ...proofMethods,
  ...deviceToolsMethods,
  /** Lists the agents the server offers, and whether each can start a session now. */
  "agents.list": { params: agentsListParamsSchema, result: agentsListResultSchema },
  "copilot.agents": {
    params: z.strictObject({ target: gitTargetSchema }),
    result: copilotAgentsResultSchema,
  },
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
  "folders.list": { params: foldersListParamsSchema, result: foldersListResultSchema },
  "projects.add": { params: projectsAddParamsSchema, result: projectsAddResultSchema },
  "projects.icon": { params: projectsIconParamsSchema, result: projectsIconResultSchema },
  "projects.rename": { params: projectsRenameParamsSchema, result: projectsRenameResultSchema },
  "projects.setArchived": {
    params: projectsSetArchivedParamsSchema,
    result: projectsAddResultSchema,
  },
  /** Changes whether a project's folder may run its own agent settings. */
  "projects.setTrust": {
    params: projectsSetTrustParamsSchema,
    result: projectsSetTrustResultSchema,
  },
  "settings.checkWindowsShells": { params: z.strictObject({}), result: z.object({}) },
  "settings.update": { params: settingsUpdateParamsSchema, result: settingsUpdateResultSchema },
  /** Answered by a server whose settings have `onlyHere`. */
  "settings.follow": { params: settingsFollowParamsSchema, result: settingsUpdateResultSchema },
  ...customLimitMethods,
  "usage.limits": { params: usageLimitsParamsSchema, result: usageLimitsResultSchema },
  "usage.spendReset": { params: usageSpendResetParamsSchema, result: agentLimitsSchema },
  "usage.report": { params: usageReportParamsSchema, result: usageReportResultSchema },
  "usage.sources": { params: usageSourcesParamsSchema, result: usageSourcesResultSchema },
  /** Newest first. The ids are valid on the server that listed them. */
  "sessions.cli": {
    params: z.object({}),
    result: z.object({
      missing: z.boolean(),
      problems: z
        .array(z.object({ name: z.string(), reason: z.enum(["signed-out", "unreadable"]) }))
        .optional(),
      home: realPathSchema.optional(),
      conversations: z.array(
        z.object({
          id: z.string().uuid(),
          key: z.string().optional(),
          agent: agentIdSchema,
          name: z.string(),
          folder: realPathSchema,
          title: sessionTitleSchema,
          updated: z.int().nonnegative(),
          active: z.boolean(),
        }),
      ),
    }),
  },
  /** Returns the existing session if another client has already continued this conversation. */
  "sessions.continueCli": {
    params: z.object({ id: z.string().uuid(), confirmed: z.boolean().optional() }),
    result: z.object({ session: entityIdSchema }),
  },
  /** Resolves one base and returns each model’s start and delivery result in request order. */
  "sessions.startComparison": { params: startComparisonSchema, result: comparisonResultSchema },
  /** Starts a session in a project, with an agent. It starts no process. */
  "sessions.start": { params: sessionsStartParamsSchema, result: sessionsStartResultSchema },
  /** Sends a message to a session, which starts a turn. */
  "sessions.sendWithSecrets": {
    params: sessionsSendWithSecretsParamsSchema,
    result: sessionsSendResultSchema,
  },
  "sessions.send": { params: sessionsSendParamsSchema, result: sessionsSendResultSchema },
  "sessions.switchAgent": {
    params: sessionsSwitchAgentParamsSchema,
    result: sessionsSwitchAgentResultSchema,
  },
  /** Closes the idle agent. The next message resumes its conversation. */
  "sessions.restartAgent": { params: oneSessionSchema, result: z.object({}) },
  "sessions.setMode": { params: sessionsSetModeParamsSchema, result: sessionsSetModeResultSchema },
  /** Switches a session's model and thinking level together. */
  "sessions.setModel": {
    params: sessionsSetModelParamsSchema,
    result: sessionsSetModelResultSchema,
  },
  /** Starts a turn in which the agent compacts the session's conversation. */
  "sessions.compact": { params: sessionsCompactParamsSchema, result: sessionsCompactResultSchema },
  /**
   * Finds the skills of the person and, in a trusted project, of the project, for an agent that need
   * not have started. For servers with `skills`.
   */
  "skills.list": { params: skillsListParamsSchema, result: skillsListResultSchema },
  /** Reads the instructions of a listed local skill without its front matter. For `skill-text`. */
  "skills.read": { params: skillsReadParamsSchema, result: skillsReadResultSchema },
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
  /**
   * Stops one thing the agent runs in the background, and nothing else. It replies once the agent
   * confirmed it, and fails with `invalid_params` when that no longer runs.
   */
  "sessions.stopBackground": {
    params: sessionsStopBackgroundParamsSchema,
    result: sessionsStopBackgroundResultSchema,
  },
  "sessions.queue": { params: sessionsQueueParamsSchema, result: sessionsQueueResultSchema },
  "sessions.unqueue": { params: sessionsUnqueueParamsSchema, result: sessionsUnqueueResultSchema },
  "sessions.editQueued": {
    params: sessionsEditQueuedParamsSchema,
    result: sessionsEditQueuedResultSchema,
  },
  "sessions.moveQueued": {
    params: sessionsMoveQueuedParamsSchema,
    result: sessionsMoveQueuedResultSchema,
  },
  "sessions.sendQueued": {
    params: sessionsSendQueuedParamsSchema,
    result: sessionsSendQueuedResultSchema,
  },
  "sessions.restoreQueued": {
    params: sessionsRestoreQueuedParamsSchema,
    result: sessionsRestoreQueuedResultSchema,
  },
  "sessions.suggestName": {
    params: sessionsSuggestNameParamsSchema,
    result: sessionsSuggestNameResultSchema,
  },
  /** Sets a session's title, as the user's own. */
  "sessions.rename": { params: sessionsRenameParamsSchema, result: sessionsRenameResultSchema },
  "sessions.unsent": { params: sessionsUnsentParamsSchema, result: sessionsUnsentResultSchema },
  "sessions.setAutoArchive": { params: sessionsSetAutoArchiveParamsSchema, result: z.object({}) },
  "sessions.previewArchive": {
    params: sessionsPreviewArchiveParamsSchema,
    result: sessionsPreviewArchiveResultSchema,
  },
  "sessions.pin": { params: sessionsPinParamsSchema, result: sessionsPinResultSchema },
  "sessions.keep": { params: sessionsKeepParamsSchema, result: sessionsKeepResultSchema },
  /** Snoozes a session until a time, or wakes it. */
  "sessions.goOn": { params: sessionsGoOnParamsSchema, result: sessionsGoOnResultSchema },
  "sessions.snooze": { params: sessionsSnoozeParamsSchema, result: sessionsSnoozeResultSchema },
  "sessions.privateFiles": {
    params: oneSessionSchema,
    result: privateFilesResultSchema,
  },
  "sessions.delete": {
    params: sessionsDeleteParamsSchema,
    result: sessionsDeleteResultSchema,
  },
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
  /** Finds words inside conversations, archived ones too. For servers with `conversation-search`. */
  "sessions.search": {
    params: sessionsSearchParamsSchema,
    result: sessionsSearchResultSchema,
  },
  ...sideChatMethods,
  ...goingBackMethods,
  /** Reads sessions by id, archived or not. */
  "sessions.get": { params: sessionsGetParamsSchema, result: sessionsGetResultSchema },
  "timeline.find": { params: timelineFindParamsSchema, result: timelineFindResultSchema },
  "timeline.fetch": { params: timelineFetchParamsSchema, result: timelineFetchResultSchema },
  /** Only the edits of a session's timeline. For servers with the feature `timeline-edits`. */
  "timeline.edits": { params: timelineEditsParamsSchema, result: timelineEditsResultSchema },
  "pages.list": { params: pagesListParamsSchema, result: pagesListResultSchema },
  "pages.read": { params: pagesReadParamsSchema, result: pagesReadResultSchema },
  "pages.restore": { params: pagesRestoreParamsSchema, result: pagesRestoreResultSchema },
  /**
   * Gives a session's newest page, or what changed since the client's cursor, and starts sending
   * every later version of its items as a `timeline.changed` event.
   */
  "timeline.subscribe": {
    params: timelineSubscribeParamsSchema,
    result: timelineSubscribeResultSchema,
  },
  "timeline.unsubscribe": {
    params: timelineUnsubscribeParamsSchema,
    result: timelineUnsubscribeResultSchema,
  },
  "git.init": { params: gitTargetParamsSchema, result: z.object({}) },
  "git.status": { params: gitStatusParamsSchema, result: gitStatusResultSchema },
  "git.turnChanges": { params: gitTurnChangesParamsSchema, result: gitTurnChangesResultSchema },
  "git.turnDiff": { params: gitTurnDiffParamsSchema, result: gitDiffResultSchema },
  "git.diff": { params: gitDiffParamsSchema, result: gitDiffResultSchema },
  "git.commits": { params: gitCommitsParamsSchema, result: gitCommitsResultSchema },
  "git.baseFiles": { params: gitBaseFilesParamsSchema, result: gitBaseFilesResultSchema },
  "git.whitespaceOnly": {
    params: gitWhitespaceOnlyParamsSchema,
    result: gitWhitespaceOnlyResultSchema,
  },
  /** Stages paths of a working folder's repository, or every change in it. */
  "git.stage": { params: gitPathsParamsSchema, result: gitWriteResultSchema },
  /** Returns staged paths, or every staged path, to what the HEAD holds. */
  "git.unstage": { params: gitPathsParamsSchema, result: gitWriteResultSchema },
  /** Commits what is staged with the user's message. */
  "git.commit": { params: gitCommitParamsSchema, result: gitCommitResultSchema },
  /** Ends the fetch, pull or push that this connection started with the same run. */
  "git.stop": { params: gitStopParamsSchema, result: z.object({}) },
  /** Fetches from the current branch's remote. */
  "git.fetch": { params: gitTargetParamsSchema, result: gitWriteResultSchema },
  /** Fast-forwards the current branch to its upstream. */
  "git.pull": { params: gitTargetParamsSchema, result: gitPullResultSchema },
  /** Pushes the current branch to the branch of the same name on its remote. */
  "git.push": { params: gitPushParamsSchema, result: gitPushResultSchema },
  /** Writes the text of a commit from the changes, with the model that writes titles. */
  "git.writeMessage": { params: gitWriteMessageParamsSchema, result: gitWriteMessageResultSchema },
  "git.branches": { params: gitBranchesParamsSchema, result: gitBranchesResultSchema },
  "git.switchBranch": { params: gitSwitchBranchParamsSchema, result: gitWriteResultSchema },
  "git.createBranch": { params: gitCreateBranchParamsSchema, result: gitWriteResultSchema },
  /** Makes a branch where the HEAD is and moves to it, with the changes. */
  "git.startBranch": { params: gitStartBranchParamsSchema, result: gitStartBranchResultSchema },
  ...pullRequestMethods,
  ...linkMethods,
  ...imageMethods,
  ...mediaMethods,
  ...portMethods,
  ...recordMethods,
  ...recordReceiverMethods,
  ...computerUseMethods,
  ...diagnosticsMethods,
  ...forgeMethods,
  ...forgeSignInMethods,
  ...gitHubRepositoryMethods,
  "forge.account": {
    params: z.object({ forge: z.literal("github"), refresh: z.boolean().optional() }),
    result: z.discriminatedUnion("state", [
      z.object({ state: z.literal("signed-in"), login: boundedText(39) }),
      z.object({
        state: z.literal("signed-out"),
        message: boundedText(500),
        /** GitHub refused a sign-in that is still kept there, as after it ran out or was taken back. */
        expired: z.literal(true).optional(),
      }),
      z.object({ state: z.literal("unavailable"), message: boundedText(500) }),
    ]),
  },
  "files.list": { params: filesListParamsSchema, result: filesListResultSchema },
  "files.readLinked": { params: filesReadLinkedParamsSchema, result: filesReadResultSchema },
  "files.read": { params: filesReadParamsSchema, result: filesReadResultSchema },
  /**
   * Searches the text of the files below a folder of a project's or a session's working folder.
   * A newer search on the same connection ends this one with `superseded`.
   */
  "files.search": { params: filesSearchParamsSchema, result: filesSearchResultSchema },
  "files.find": { params: filesFindParamsSchema, result: filesFindResultSchema },
  /** Says which files the names in a text mean. For servers with `file-names`. */
  "files.locate": { params: filesLocateParamsSchema, result: filesLocateResultSchema },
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
  "titleApi.state": {
    params: z.strictObject({}),
    result: z.object({ keySet: z.boolean(), canWriteTitles: z.boolean() }),
  },
  "titleApi.setKey": {
    params: titleEndpointSchema.extend({ key: cloudKeySchema }),
    result: z.object({}),
  },
  "titleApi.removeKey": { params: z.strictObject({}), result: z.object({}) },
  "titleApi.check": {
    params: z.strictObject({
      endpoint: titleEndpointSchema.optional(),
      model: titleModelSchema.optional(),
      key: cloudKeySchema.nullable().optional(),
    }),
    result: z.object({
      models: z.array(titleModelSchema),
      respondingModel: titleModelSchema.optional(),
    }),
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
  "dictation.deleteModel": {
    params: dictationDeleteModelParamsSchema,
    result: dictationDeleteModelResultSchema,
  },
  /** Forgets a remembered GPU failure, so that the next load tries the GPU again. */
  "dictation.resetGpu": {
    params: dictationResetGpuParamsSchema,
    result: dictationResetGpuResultSchema,
  },
  "dictation.unload": { params: dictationUnloadParamsSchema, result: dictationUnloadResultSchema },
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
  "dictation.skipCleanUp": {
    params: dictationFinishParamsSchema,
    result: dictationFinishResultSchema,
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
  "worktrees.prepare": {
    params: worktreesPrepareParamsSchema,
    result: worktreesPrepareResultSchema,
  },
  "worktrees.release": { params: worktreesReleaseParamsSchema, result: z.object({}) },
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
  "sessions.setupAfterCleanup": {
    params: setupAfterCleanupSchema,
    result: sessionsWorktreeSetupResultSchema,
  },
  "worktrees.cleanCaches": {
    params: worktreesCleanCachesParamsSchema,
    result: worktreesCleanCachesResultSchema,
  },
  "sessions.worktreeSetup": {
    params: sessionsWorktreeParamsSchema,
    result: sessionsWorktreeSetupResultSchema,
  },
  "sessions.retryWorktreeSetup": {
    params: worktreeSetupActionSchema,
    result: sessionsWorktreeSetupResultSchema,
  },
  "sessions.cancelWorktreeSetup": {
    params: worktreeSetupActionSchema,
    result: sessionsWorktreeSetupResultSchema,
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
  "terminals.create": { params: terminalsCreateParamsSchema, result: terminalsCreateResultSchema },
  /** Registers a transfer for a terminal: its snapshot, then its output, come as data frames. */
  "terminals.attach": { params: terminalsAttachParamsSchema, result: terminalsAttachResultSchema },
  "terminals.detach": { params: terminalsDetachParamsSchema, result: terminalsDetachResultSchema },
  "terminals.input": { params: terminalsInputParamsSchema, result: terminalsInputResultSchema },
  /** What a terminal shows, as text. */
  "terminals.read": { params: terminalsReadParamsSchema, result: terminalsReadResultSchema },
  "terminals.resize": { params: terminalsResizeParamsSchema, result: terminalsResizeResultSchema },
  /** Hangs up a terminal's shell and removes the terminal. */
  "terminals.close": { params: terminalsCloseParamsSchema, result: terminalsCloseResultSchema },
  /**
   * Uploads an attachment: its bytes follow the request in data frames of its transfer, and the
   * reply comes once they are all stored.
   */
  "attachments.upload": {
    params: attachmentsUploadParamsSchema.refine(({ audio, asFile }) => !(audio && asFile)),
    result: attachmentsUploadResultSchema,
  },
  "attachments.cancelUpload": {
    params: attachmentsUploadParamsSchema.pick({ transfer: true }),
    result: z.object({}),
  },
  /**
   * Gives the bytes of a stored recording, for playing it. Fails with `not_found` for an id that
   * names no recording, or one whose file was removed. Only with the feature `audio-attachments`.
   */
  "attachments.read": {
    params: attachmentsReadParamsSchema,
    result: attachmentsReadResultSchema,
  },
  ...webhookMethods,
  ...scheduleMethods,
  ...missionMethods,
  ...sessionMoveMethods,
} as const satisfies Record<string, MethodSpec>;

export type MethodName = keyof typeof methods;
type CallMethods = typeof methods;
export type CallName = keyof CallMethods;

export type Params<M extends CallName> = z.input<CallMethods[M]["params"]>;

/** A method's params, as parsed by its schema: what a server's handler is given. */
export type ParsedParams<M extends CallName> = z.output<CallMethods[M]["params"]>;

export type Result<M extends CallName> = z.output<CallMethods[M]["result"]>;

export function isMethodName(name: string): name is MethodName {
  return Object.hasOwn(methods, name);
}

export interface EventSpec {
  data: z.ZodType<Record<string, unknown>>;
}

/** A client checks each event's data against its entry, and ignores an event that is not here. */
export const events = {
  "browser.cancel": browserCancel,
  "browser.release": browserRelease,
  "browser.endFilm": browserEndFilm,
  ...setupEvents,
  ...forgeSignInEvents,
  ...cloneEvents,
  ...phoneEvents,
  ...computersEvents,
  ...accessEvents,
  ...hubEvents,
  ...computerLinksEvents,
  ...guestEvents,
  ...deviceEvents,
  ...savedSettingsEvents,
  /** One or more changes to the directory, sent to a connection that subscribed to it. */
  "directory.changed": { data: directoryChangedSchema },
  "notifications.sent": { data: notificationsSentSchema },
  /** New versions of a session's items, sent to a connection that subscribed to its timeline. */
  "timeline.changed": { data: timelineChangedSchema },
  ...sideChatEvents,
  "dictation.wordListChanged": { data: dictationWordListChangedSchema },
  /** The whole dictation state, sent to a connection that subscribed to it after each change. */
  "dictation.changed": { data: dictationChangedSchema },
  ...readAloudEvents,
  /** The text of one piece of a dictation, sent to the connection that began it, in piece order. */
  "dictation.text": { data: dictationTextSchema },
  "dictation.cleaning": { data: dictationFinishParamsSchema },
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
  "terminals.openPage": { data: terminalsOpenPageSchema },
  "terminals.resync": { data: terminalsResyncSchema },
} as const satisfies Record<string, EventSpec>;

export type EventName = keyof typeof events;

export type EventData<N extends EventName> = z.output<(typeof events)[N]["data"]>;

/** The schema of an event's data, or undefined for an event this version does not know. */
export function eventDataSchema(name: string): z.ZodType<Record<string, unknown>> | undefined {
  const table: Readonly<Record<string, EventSpec>> = events;
  return Object.hasOwn(table, name) ? table[name]?.data : undefined;
}
