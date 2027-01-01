import { gitTextRulesFeature } from "./git-text.ts";
import { sessionTitleInstructionsFeature } from "./title-instructions.ts";
import { hubDevicesFeature } from "./hub-devices.ts";
import { phoneSignOutFeature } from "./phones.ts";
import {
  moveSettingsFeature,
  moveHistoryFeature,
  moveProposalsFeature,
  sessionMoveFeature,
} from "./session-move.ts";
import { webhooksFeature, webhookDeliveriesFeature } from "./webhooks.ts";
import { computerUseFeature, computerProcessesFeature } from "./computer-use.ts";
import { mediaFeature } from "./media.ts";
import { otherComputersFeature } from "./computers.ts";
import { forgeSignInFeature, forgeToolFeature } from "./forge-sign-in.ts";
import { cloneDetailsFeature } from "./clones.ts";
import { gitHubRepositoriesFeature } from "./github-repositories.ts";
import {
  guestLoansFeature,
  guestNoticesFeature,
  guestsFeature,
  guestsOutsideFeature,
} from "./guests.ts";
import { changeNoticesFeature } from "./notifications.ts";
import { browserPreviewFeature } from "./browser-preview.ts";
import { browserFilmFeature } from "./browser-film.ts";
import { computerLinksFeature } from "./computer-links.ts";
import { hubFeature, hubMcpFeature, hubMcpMovesFeature, hubReachFeature } from "./hub.ts";
import {
  mcpAgentAddFeature,
  mcpAppsFeature,
  mcpCommandStartupFeature,
  mcpEditsFeature,
} from "./mcp.ts";
import {
  missionEditsFeature,
  missionLibraryFeature,
  missionKeptFilesFeature,
  missionLimitsFeature,
  missionLooksFeature,
  missionMessagesFeature,
  missionMovesFeature,
  missionNamesFeature,
  missionNoticesFeature,
  missionPauseFeature,
  missionRestartFeature,
  missionRuleChangesFeature,
  missionsFeature,
  missionThreadEditsFeature,
  missionThreadItemsFeature,
  missionThreadNamesFeature,
  missionSuggestionsFeature,
  missionFolderAsksFeature,
  missionThreadsFeature,
  missionUsageFeature,
} from "./missions.ts";
import { faviconFeature, imageReadFeature } from "./images.ts";
import { sessionPortsFeature, sessionServersFeature } from "./ports.ts";
import type { Hello } from "./messages.ts";
import { scheduleDeliveryFeature } from "./schedules.ts";
import { skillsFeature, skillTextFeature } from "./commands.ts";
import { linkedFileReadFeature, fileNamesFeature, fileViewsFeature } from "./files.ts";
import { goingBackFeature, guardedEditsFeature } from "./going-back.ts";
import {
  conversationSearchFeature,
  missionConversationSearchFeature,
  projectConversationSearchFeature,
  sessionSearchFeature,
} from "./session-search.ts";
import { buildFilesFeature } from "./build-files.ts";
import { buildsFeature } from "./builds.ts";
import { proofsFeature } from "./proofs.ts";
import { deviceInputFeature } from "./device-input.ts";
import { deviceToolsFeature } from "./device-tools.ts";
import {
  desktopControlFeature,
  desktopPasteFeature,
  desktopVideoFeature,
  agentDesktopsFeature,
  deviceMakeFeature,
  devicePairFeature,
  devicePhonesFeature,
  devicesFeature,
  deviceTestControlsFeature,
  deviceHelperSettingsFeature,
  deviceStartFeature,
  devicePauseFeature,
  deviceUseFeature,
} from "./devices.ts";
import { diagnosticsFeature } from "./diagnostics.ts";
import { recordFeature } from "./record.ts";
import { recordReceiverFeature } from "./record-receiver.ts";
import { folderCustomIconsFeature } from "./folder-marks.ts";
import {
  commandPagesFeature,
  folderCommandsFeature,
  repositoryDefaultsFeature,
} from "./folder-commands.ts";
import { folderArchiveFeature, projectRemovalCountFeature } from "./projects.ts";
import { folderAgentsFeature, projectChoicesFeature } from "./project-choices.ts";
import {
  projectPlacesFeature,
  projectRelocationFeature,
  sessionFolderRecoveryFeature,
  sessionFolderMoveFeature,
} from "./project-places.ts";
import { sharedProjectsFeature, folderPinsFeature, folderOrderFeature } from "./shared-projects.ts";
import {
  deleteSessionFeature,
  privateFilesFeature,
  deleteSessionWorktreeFeature,
  keepRunsFeature,
  startAnewFeature,
  restartAgentFeature,
  checkedSessionActionsFeature,
  checkedReadsFeature,
  restorePinFeature,
  timelineFindFeature,
  manualWakeFeature,
  suggestNameFeature,
} from "./sessions.ts";
import {
  composerReferencesFeature,
  quickRepliesFeature,
  sideChatListFeature,
  sideChatsFeature,
} from "./side-chats.ts";
import { terminalOpenPageFeature, terminalReadFeature } from "./terminals.ts";
import { savedSettingsFeature, sessionPinOrderFeature } from "./settings-sync.ts";
import { speechRecommendationFeature } from "./speech-recommendation.ts";

/**
 * The protocol major version. Two peers can talk when theirs are equal. It goes up only for a
 * change that cannot be made by growth alone.
 */
export const protocolMajor = 1;
export const worktreeRestoreFeature = "worktree-restore";
export const worktreeArchiveCommandFeature = "worktree-archive-command";
export const copilotOptionsFeature = "copilot-options";
export const gitAutoPullFeature = "git-auto-pull";
export const worktreeCacheCleanupFeature = "worktree-cache-cleanup";
export const worktreePreparationFeature = "worktree-preparation";
export const worktreeSetupFeature = "worktree-setup";
export const worktreeSetupWaitFeature = "worktree-setup-wait";
export const agentLaunchFeature = "agent-launch";
export const agentUpdatesFeature = "agent-updates";
export const agentUpdateChecksFeature = "agent-update-checks";
export const acpDetailsFeature = "acp-details";
export const acpDownloadsFeature = "acp-downloads";
export const acpOffersFeature = "acp-offers";
export const customAcpFeature = "custom-acp";
export const acpUpdateTargetFeature = "acp-update-target";
export const cancelUploadFeature = "cancel-upload";

export const forgeCheckRunFeature = "forge-check-run";
export const forgeSinceLookFeature = "forge-since-look";
export const cliConversationsFeature = "cli-conversations";
export const customLimitsFeature = "custom-limits";
export const checkedSessionListWritesFeature = "checked-session-list-writes";
export const usagePricingFeature = "usage-pricing";
export const usageChoiceFeature = "usage-choice";
export const resetIdFeature = "reset-id";
export const archiveAfterMergeFeature = "archive-after-merge";
export const automaticArchiveFeature = "automatic-archive";
export const forgeCommentKindFeature = "forge-comment-kind";
export const forgeStartRemoteFeature = "forge-start-remote";
export const forgeComparisonFeature = "forge-comparison";
export const forgeIssueVersionFeature = "forge-issue-version";
export const forgeConfirmationFeature = "forge-confirmation";
export const forgeRevertFeature = "github-revert";
export const forgeStackMergeFeature = "github-stack-merge";
export const keptFiltersFeature = "kept-filters";
export const portForwardFamilyFeature = "portForwardFamily";
export const phoneDoorFeature = "phoneDoor";
export const noFolderFeature = "no-folder";
export const newFolderFeature = "new-folder";
export const firstCommitFeature = "first-commit";
export const gitStatusPagesFeature = "git-status-pages";
export const gitInitFeature = "git-init";
export const gitCommitIndexFeature = "git-commit-index";
export const gitCommitCheckoutFeature = "git-commit-checkout";
export const gitPushHooksFeature = "git-push-hooks";
export const gitPushCheckoutFeature = "git-push-checkout";
export const gitPushExpectedFeature = "git-push-expected";
export const gitTurnChangesFeature = "git-turn-changes";
export const gitCommitsFeature = "git-commits";
export const gitBranchReviewFeature = "git-branch-review";
export const gitCommitLookupFeature = "git-commit-lookup";
export const gitWhitespaceOnlyFeature = "git-whitespace-only";
export const gitSwitchFeature = "git-switch";
export const gitCreateBranchFeature = "git-create-branch";
export const putOnGitHubFeature = "put-on-github";
export const gitFoldersFeature = "git-folders";
export const queueActionRevisionsFeature = "queue-action-revisions";
export const queuedFileReuseFeature = "queued-file-reuse";
export const heldMessagesFeature = "held-messages";
export const queueRevisionsFeature = "queue-revisions";
export const queueEditsFeature = "queue-edits";
export const folderApprovalsFeature = "folder-approvals";
export const answerAttachmentsFeature = "answer-attachments";
export const questionLimitsFeature = "question-limits";
export const sayInsteadFeature = "say-instead";
export const subagentStepsFeature = "subagent-steps";
export const backgroundRequestsFeature = "background-requests";
export const goOnFeature = "go-on";
export const sessionsGoOnFeature = "sessions-go-on";
export const quotePlacesFeature = "quote-places";
export const modelComparisonFeature = "model-comparison";
export const messageSecretsFeature = "message-secrets";
export const messageKeysFeature = "message-keys";
export const changedVariablesFeature = "changed-variables";
export const changedSettingsFeature = "changed-settings";
export const changedQuickRepliesFeature = "changed-quick-replies";
export const sideChatKeysFeature = "side-chat-keys";
export const replaceSideChatFeature = "replace-side-chat";
export const replaceVariableFeature = "replace-variable";
export const voiceRepliesFeature = "voice-replies";
export const questionFieldStartFeature = "question-field-start";
export const queueActionsFeature = "queue-actions";
export const browserOpenFeature = "browserOpen";
export const browserScreenshotFeature = "browserScreenshot";
export const agentBrowserAccessFeature = "agent-browser-access";

export function browserOpenInUse(features: readonly string[]) {
  return (
    features.includes(browserOpenFeature) &&
    features.includes("clientRequests") &&
    features.includes("browserActions")
  );
}

export const windowsShellFeature = "windows-shell";

/**
 * The features this client supports. It announces them in its hello except for
 * `mission-restart`, which only the server announces.
 */
export const supportedFeatures: readonly string[] = [
  "dictation",
  "schedule-checks",
  "project-icons",
  faviconFeature,
  "dictation-engines",
  "dictation-corrections",
  "short-text-writers",
  "dictation-options",
  "checked-word-edits",
  voiceRepliesFeature,
  questionFieldStartFeature,
  "audio-attachments",
  "large-attachments",
  "favorites",
  "read-aloud",
  "automation-notifications",
  "session-links",
  "git-stop",
  "phones",
  phoneSignOutFeature,
  timelineFindFeature,
  "timeline-edits",
  forgeSignInFeature,
  forgeToolFeature,
  forgeCommentKindFeature,
  forgeStartRemoteFeature,
  forgeComparisonFeature,
  forgeConfirmationFeature,
  forgeIssueVersionFeature,
  forgeRevertFeature,
  forgeStackMergeFeature,
  forgeCheckRunFeature,
  forgeSinceLookFeature,
  savedSettingsFeature,
  sessionPinOrderFeature,
  keptFiltersFeature,
  newFolderFeature,
  firstCommitFeature,
  noFolderFeature,
  otherComputersFeature,
  gitSwitchFeature,
  gitCreateBranchFeature,
  gitFoldersFeature,
  gitTurnChangesFeature,
  gitCommitsFeature,
  gitBranchReviewFeature,
  gitCommitLookupFeature,
  gitWhitespaceOnlyFeature,
  "git-auto-stage",
  "pull-publish-expected",
  gitInitFeature,
  gitStatusPagesFeature,
  putOnGitHubFeature,
  gitPushExpectedFeature,
  gitCommitCheckoutFeature,
  gitCommitIndexFeature,
  gitPushCheckoutFeature,
  gitPushHooksFeature,
  "review-requests",
  "pull-chains",
  gitHubRepositoriesFeature,
  cloneDetailsFeature,
  "github-run-approval",
  hubFeature,
  hubMcpFeature,
  hubMcpMovesFeature,
  hubDevicesFeature,
  computerLinksFeature,
  sessionServersFeature,
  recordFeature,
  diagnosticsFeature,
  recordReceiverFeature,
  guestsFeature,
  guestNoticesFeature,
  guestLoansFeature,
  webhooksFeature,
  webhookDeliveriesFeature,
  changeNoticesFeature,
  conversationSearchFeature,
  projectConversationSearchFeature,
  missionConversationSearchFeature,
  sessionSearchFeature,
  speechRecommendationFeature,
  folderApprovalsFeature,
  answerAttachmentsFeature,
  questionLimitsFeature,
  sayInsteadFeature,
  subagentStepsFeature,
  backgroundRequestsFeature,
  sharedProjectsFeature,
  composerReferencesFeature,
  sideChatsFeature,
  sideChatListFeature,
  quickRepliesFeature,
  replaceSideChatFeature,
  sideChatKeysFeature,
  terminalReadFeature,
  terminalOpenPageFeature,
  queueEditsFeature,
  queueRevisionsFeature,
  queueActionRevisionsFeature,
  heldMessagesFeature,
  queuedFileReuseFeature,
  queueActionsFeature,
  agentDesktopsFeature,
  desktopControlFeature,
  desktopPasteFeature,
  desktopVideoFeature,
  devicesFeature,
  deviceTestControlsFeature,
  deviceHelperSettingsFeature,
  deviceInputFeature,
  devicePauseFeature,
  deviceUseFeature,
  deviceStartFeature,
  deviceMakeFeature,
  devicePhonesFeature,
  devicePairFeature,
  deviceToolsFeature,
  buildsFeature,
  buildFilesFeature,
  proofsFeature,
  fileNamesFeature,
  linkedFileReadFeature,
  fileViewsFeature,
  mediaFeature,
  cancelUploadFeature,
  modelComparisonFeature,
  messageKeysFeature,
  messageSecretsFeature,
  changedVariablesFeature,
  changedSettingsFeature,
  changedQuickRepliesFeature,
  replaceVariableFeature,
  goOnFeature,
  sessionsGoOnFeature,
  projectPlacesFeature,
  projectRelocationFeature,
  sessionFolderRecoveryFeature,
  sessionFolderMoveFeature,
  skillsFeature,
  skillTextFeature,
  projectChoicesFeature,
  folderAgentsFeature,
  folderCustomIconsFeature,
  projectRemovalCountFeature,
  folderCommandsFeature,
  repositoryDefaultsFeature,
  commandPagesFeature,
  worktreeRestoreFeature,
  copilotOptionsFeature,
  worktreeCacheCleanupFeature,
  worktreePreparationFeature,
  worktreeSetupFeature,
  worktreeSetupWaitFeature,
  worktreeArchiveCommandFeature,
  folderPinsFeature,
  folderOrderFeature,
  folderArchiveFeature,
  goingBackFeature,
  guardedEditsFeature,
  quotePlacesFeature,
  keepRunsFeature,
  checkedSessionActionsFeature,
  checkedReadsFeature,
  restorePinFeature,
  manualWakeFeature,
  checkedSessionListWritesFeature,
  suggestNameFeature,
  deleteSessionFeature,
  privateFilesFeature,
  deleteSessionWorktreeFeature,
  sessionMoveFeature,
  moveHistoryFeature,
  moveProposalsFeature,
  moveSettingsFeature,
  missionsFeature,
  missionEditsFeature,
  missionLooksFeature,
  missionThreadsFeature,
  missionUsageFeature,
  missionThreadEditsFeature,
  missionRuleChangesFeature,
  missionThreadItemsFeature,
  missionThreadNamesFeature,
  missionSuggestionsFeature,
  missionFolderAsksFeature,
  missionNoticesFeature,
  missionLibraryFeature,
  missionPauseFeature,
  missionLimitsFeature,
  missionMovesFeature,
  missionKeptFilesFeature,
  missionMessagesFeature,
  missionRestartFeature,
  missionNamesFeature,
  mcpAppsFeature,
  mcpEditsFeature,
  mcpCommandStartupFeature,
  mcpAgentAddFeature,
  startAnewFeature,
  restartAgentFeature,
  computerUseFeature,
  computerProcessesFeature,
  agentLaunchFeature,
  agentUpdatesFeature,
  acpOffersFeature,
  agentUpdateChecksFeature,
  customAcpFeature,
  acpDownloadsFeature,
  acpDetailsFeature,
  acpUpdateTargetFeature,
  archiveAfterMergeFeature,
  automaticArchiveFeature,
  resetIdFeature,
  cliConversationsFeature,
  usageChoiceFeature,
  customLimitsFeature,
  usagePricingFeature,
  scheduleDeliveryFeature,
  gitTextRulesFeature,
  gitAutoPullFeature,
  sessionTitleInstructionsFeature,
  "pi-extension-ui",
  "pi-fast",
  windowsShellFeature,
  agentBrowserAccessFeature,
  browserOpenFeature,
  browserScreenshotFeature,
];

/**
 * A phone that announces it sends back the fields of `agentPreferences` that it does not know. An
 * earlier phone leaves them out, and with them the variables.
 */
export const agentFieldsFeature = "agent-fields";
/** The `app.name` in the hello of the Android app. */
export const androidAppName = "whaleshark-android";

/**
 * The feature flags a server announces. `dictation`: it transcribes speech, with the
 * `dictation.*` methods. `project-icons`: it answers `projects.icon`.
 * `voice-replies`: `dictation.begin` takes `voiceReply` for short spoken answers.
 * `dictation-engines`: `dictation.begin` takes `engine` and `terms`. `audio-attachments`: it stores
 * recordings, attachments of the kind `audio`, and answers `attachments.read`; without the flag in
 * use, it shows a recording to the client as a `file`. `large-attachments` raises the negotiated
 * limits on count, file, image and total bytes for session messages. `favorites`: it keeps
 * the starred models, with the `favorites.*` methods and the directory entity of that kind.
 * `read-aloud`: it reads text aloud with the `readAloud.*` methods. `automation-notifications`: it
 * also notifies when an automation's run fails, with a notification that names the automation in
 * place of a session. `session-links`: a session holds several pull requests and issues, with the
 * `links.*` methods and `links` in its directory entity. `phones`: it lets phones in with a code,
 * with the `phones.*` methods. `phone-names`: a phone tells it its name with `phones.introduce`.
 * `phone-sign-out`: it identifies the current pairing and answers `phones.signOutOthers`.
 * `visualChecks`: it may ask the client to draw a visual out of sight,
 * with the client method `visual.check`. `grown-items`: to a client that also announces it, a
 * `timeline.changed` event sends only the text added to an item, in `grown`.
 * `timeline-find`: it searches one page of a conversation with `timeline.find`.
 * `timeline-edits`: it answers `timeline.edits`. `agent-fields`: it keeps
 * the variables of agents when a phone without the flag saves `agentPreferences`. `phoneDoor`: with
 * `portForwardStreams` also in use, a client may open streams to the SSH server for phones, and
 * `phones.pair` takes `door`.
 * `pull-chains`: pull request details can include the chain of branches.
 * `forge-check-run`: run reads and reruns can follow the repository of a pull request.
 * `forge-since-look`: it gives file blob IDs and compares a file with an earlier pull request head.
 * `forge-comment-kind`: comment reads can select the issue or pull request repository.
 * `forge-start-remote`: a pull request start can ask for the fetch remote of its repository.
 * `forge-comparison`: it checks the repository, head and base when reading changed files and diffs.
 * `forge-issue-version`: it checks the issue version before replacing labels, assignees or a milestone.
 * `forge-confirmation`: it checks the confirmed base before merging and attempt before cancelling.
 * `github-revert`: it opens a pull request that reverts a merged one with `forge.revertPullRequest`.
 * `github-sign-in`: it signs in to GitHub with `forge.signIn`. `github-tool`: that also
 * downloads GitHub's tool where it is missing, and says how far it is. `saved-settings`: it keeps a copy of
 * the settings that follow a person, with the `savedSettings.*` methods. `kept-filters`: the Forge lists share named filters.
 * `new-folder`: it makes the
 * folder of a new project with `projects.create`. `other-computers`: it tells how other devices reach
 * its computer and carries requests for access, with the `computers.*` and `access.*` methods and
 * `phones.letIn`. `git-folders`: it finds repositories with `folders.repositories`.
 * `git-status-pages`: it can read the rest of a long Git status.
 * `git-init`: it can start Git in a working folder.
 * `git-commit-index`: staging, committing and publishing can check the reviewed index.
 * `git-commit-checkout`: a commit checks the displayed checkout before staging.
 * `git-push-hooks`: an agent can push before opening a pull request, with one-use hook approval.
 * `git-push-checkout`: an ordinary push checks the displayed checkout.
 * `git-push-expected`: it checks the repository, branch and commit before a push.
 * `git-commits`: it lists branch commits and reads their changes.
 * `git-branch-review`: it compares exact branches and reads commit details and history.
 * `git-commit-lookup`: it resolves a local commit by full or abbreviated ID.
 * `git-whitespace-only`: it names the files with only whitespace changes with `git.whitespaceOnly`.
 * `git-create-branch`: it creates and switches to an exact local name with `git.createBranch`.
 * `git-switch`: it lists and switches branches with `git.branches` and `git.switchBranch`.
 * `clone-details`: clone updates include transfer speed and a redacted Git diagnosis.
 * `github-repositories`: it lists the repositories on GitHub with `forge.repositories` and
 * `projects.repositories`, and `projects.clone` chooses the folder. `hub`: it can
 * collect the notices of the person's other computers, or hand its own over, with the `hub.*` methods.
 * `hub-devices`: the hub can approve and remove devices for computers that allow it.
 * `hub-mcp-moves`: it checks the original definition on a move and reports cancelled and suppressed servers.
 * `hub-mcp`: it runs MCP servers for the others as the hub, and uses the ones of its hub.
 * `hub-reach`: it takes `hub.reach`, and with `portForwardStreams` also in use, a client of the hub
 * may open streams to the SSH servers of the computers that joined.
 * `favicons`: it answers `images.favicon` for website links.
 * `image-read`: it gives images of messages, files and changes with `images.read`.
 * `session-ports`: it lists the ports of a session's programs with `ports.list`, and a stream reaches
 * programs that listen on `::1` only.
 * `session-servers`: it identifies session listeners and takes `ports.stop` for verified ones.
 * `record`: it takes what an app measured with `record.add`, and gives its record with
 * `record.export`.
 * `diagnostics`: it says what was slow or failed with `record.report`.
 * `queue-action-revisions`: Remove and Send now check a supplied revision.
 * `queued-file-reuse`: queue entries list previously sent attachment ids in `reused`.
 * `held-messages`: a follow-up marked held requires an explicit send.
 * `queue-revisions`: a queued edit must match the revision the editor opened.
 * `queue-edits`: it changes a queued message in its place with `sessions.editQueued`.
 * `background-requests`: a request from background work carries `background: true`.
 * `say-instead`: an answer that refuses an approval may carry what to do instead.
 * `go-on`: `sessions.goOn` continues one session after its usage limit resets.
 * `sessions-go-on`: it writes down what a stop cuts off, so that every session goes on after a
 * restart, and an update need not wait for the sessions.
 * `quote-places`: it keeps the places of quoted answers with sent messages.
 * `message-secrets`: keyed messages can give commands temporary files. Folder secrets can be restored.
 * `message-keys`: `sessions.send` takes `key`, so that a message sent twice arrives once.
 * `changed-variables`: `projects.setVariables` takes `changed`, so that two apps can change
 * different variables at once. `changed-settings`: `settings.update` takes `changed` for its lists.
 * `changed-quick-replies`: it takes `changed.quickReplies` too.
 * `queue-actions`: it moves, sends and puts back queued messages with `sessions.moveQueued`,
 * `sessions.sendQueued` and `sessions.restoreQueued`.
 * `record-receiver`: it can send its record to a receiver of the person, with the methods
 * `record.receiver`, `record.setReceiver`, `record.removeReceiver` and `record.testReceiver`.
 * `guests`: as the hub it lets a guest watch one session in a browser, with the `guests.*` methods.
 * `guest-notices`: it also notifies when a link was made or links were switched on, with a
 * notification that names neither a session nor an automation.
 * `guest-loans`: it lends its sessions to its hub with `guests.lend`, and as the hub it lets guests
 * watch what other computers lend.
 * `webhook-deliveries`: grouping, delivery inspection and samples on the hub.
 * `webhooks`: the hub receives signed deliveries with the `webhooks.*` methods.
 * `guests-outside`: it lets guests in from outside of its computer once a person chose that with
 * `guests.outside`.
 * `change-notices`: it also notifies when a device was let in, the hub was changed or an MCP server
 * was shared through the hub, with a notification that names the change.
 * `conversation-search`: it finds words inside conversations with `sessions.search`.
 * `project-conversation-search`: `sessions.search` accepts a project id.
 * `mission-conversation-search`: `sessions.search` accepts the id of a mission.
 * `dictation-recommend`: it says which speech model suits a person with `dictation.recommend`.
 * `shared-projects`: it tells which projects are the same on several computers, shares their name
 * and how their sessions start, and gets one from another computer with `projects.bring`.
 * `quick-replies`: sessions.send and sessions.sendQueued accept quickReply to request a reply
 * alongside a steer. The server sends quickReplies.changed alongside a subscribed timeline.
 * `side-chats`: it keeps a chat beside a session, with the `sideChats.*` methods, for agents whose
 * capabilities have `sideChat`.
 * `side-chat-list`: it lists, creates, opens and archives independent side chats of a session.
 * `side-chat-keys`: it takes a side question once and checks its key when reopening.
 * `replace-side-chat`: it checks the current chat id before replacing a side chat.
 * `terminal-read`: it gives the lines of a terminal as text with `terminals.read`.
 * `devices`: it lists emulators and shows their screens with the `devices.*` methods.
 * `agent-desktops`: a Linux server includes session desktops for clients that also announce it.
 * `desktop-control`: it holds a desktop for a viewer and shares its text clipboard.
 * `desktop-paste`: it pastes desktop text through the clipboard and acknowledges paste requests.
 * `desktop-video`: it sends a desktop as H.264 to a client that also announces it.
 * `device-input`: it takes touches, keys and text for a device that it shows.
 * `device-pause`: the video tells viewers when input stops during a restart.
 * `device-use`: it says which agent acts on a device, and takes `devices.giveBack`.
 * `device-start`: it starts and stops emulators, and says so in `DeviceList.emulators`.
 * `device-make`: it makes, changes and deletes emulators of its own.
 * `device-phones`: it lists real phones too.
 * `device-pair`: it pairs with a phone by the code that the phone shows, with `devices.pair`.
 * `device-tools`: it installs the tools for devices with `devices.installTools`.
 * `builds`: its agents offer builds, and it opens them on devices with `devices.openBuild`.
 * `build-files`: it sends the file of a build with `builds.read`.
 * `proofs`: its agents show their work as items of the kind `proof`. To a client without it, such an
 * item is a notice with its title and advice.
 * `file-views`: files can be shown as Markdown, tables or drawings with SVG support in `images.read`.
 * `linked-file-read`: files.readLinked reads one file named by a completed answer.
 * `file-names`: it says which files the names in a text mean with `files.locate`.
 * `cancel-upload`: `attachments.cancelUpload` discards an unfinished transfer on this connection.
 * `media`: it gives parts of files and attachments with `media.read`.
 * `first-commit`: a new folder gets a README and a first commit, `projects.create` says why when it
 * has none, and `projects.freeName` gives a name that is not taken.
 * `project-places`: it says where projects may come from with `projects.places`, looks up one
 * repository with `forge.repository`, has the setting `projectsFolder`, and asks about trust only
 * for a folder that holds something an agent reads by itself.
 * `project-relocation`: it checks a folder with `projects.missing` and accepts a replacement
 * with `projects.relocate`.
 * `session-folder-recovery`: `sessions.continueWithoutFolder` lets one session whose folder
 * is missing continue in a new private folder.
 * `session-folder-move`: `sessions.moveToFolder` changes where the next turn runs on the same
 * computer and leaves files behind. `no-folder` requests a fresh private folder.
 * `skills`: it finds the skills of an agent before it starts with `skills.list`.
 * `skill-text`: it offers local skill instructions as editable text with `skills.read`.
 * `repository-defaults`: folder defaults and per-command review for whaleshark.json.
 * `folder-commands`: saves commands with `projects.setChoices` and runs one with `terminals.create`.
 * `command-pages`: a saved command has the address of its page in `page`.
 * `worktree-restore`: a person can send to restore a missing or cleaned worktree.
 * `worktree-archive-command`: run one approved command when the last worktree session is archived.
 * `worktree-cache-cleanup`: review ignored caches and run approved setup after cleanup.
 * `worktree-preparation`: a draft can request a detached checkout and pass its UUID at start.
 * `worktree-setup-wait`: the first agent turn can wait for approved setup to succeed.
 * `worktree-setup`: a folder can run one approved command in a new worktree and track its attempts.
 * `project-choices`: a project keeps the agent, model and permission mode of its new sessions and its
 * icon, with `projects.setChoices` and `projects.icons`.
 * `folder-custom-icons`: a folder can have a coloured symbol, an emoji or initials in `folderMark`.
 * `project-removal-count`: `projects.remove` checks the confirmed session count.
 * `folder-archive`: `projects.setArchived` changes the live folder’s `archived` flag.
 * `session-pin-order`: shares the order of pinned sessions through saved settings.
 * `folder-order`: shared manual folder positions and the choice of ordering.
 * `folder-pins`: the order of pinned folders follows the person in `sidebar.pinnedFolders`.
 * `going-back`: it answers `sessions.points`, `sessions.goBack`, `sessions.undoGoBack` and
 * `sessions.copy`, and `sessions.send` takes `replaces`.
 * `guarded-edits`: `sessions.send` checks `replaceThrough` before replacing a message.
 * `start-anew`: `sessions.switchAgent` takes `giveSummary` to start the same agent anew.
 * `restart-agent`: `sessions.restartAgent` closes the idle agent and keeps its conversation.
 * `session-move-settings`: it can negotiate Fast mode and Ultracode on moves.
 * `session-move-proposals`: it can confirm a proposal and continue on the receiving computer.
 * `session-move-history`: it can compare Git histories for a manually selected project.
 * `session-move`: it can send and receive sessions over a computer link.
 * `delete-session-files`: apps can check the size of a private folder and ask to delete its files.
 * `delete-session-worktree`: apps can ask what becomes of a session's worktree when the session is
 * deleted, and have it removed too.
 * `delete-session`: `sessions.delete` removes one archived session for good.
 * `keep-runs`: `sessions.keep` puts a session that a run started among the sessions of the person.
 * `missions`: it keeps streams of work with a coordinator, with the `missions.*` methods and the
 * directory entity `mission`. A client that announces it shows their sessions inside them.
 * `mcp-edits`: `mcp.update` checks the original fields in `ifUnchanged` before saving.
 * `mcp-agent-add`: a local MCP server can be added from a turn with private key entry.
 * `mcp-command-startup`: local commands start on demand unless `startWithSession` is true.
 * `mission-edits`: `missions.update` checks the original values in `ifUnchanged` before saving.
 * `mission-looks`: a mission keeps a `color`.
 * `mission-threads`: it says where each thread of a mission stands, with the directory entity
 * `mission-thread` and the method `missions.threads`.
 * `mission-usage`: it says what each thread of a mission used, with the method `missions.usage`.
 * `mission-thread-edits`: a person resolves a thread, opens it again or turns it down, with
 * `missions.changeThread`.
 * `mission-rule-changes`: the coordinator changes the rules when the last message of the person asks
 * for it. A `notice` with `rules` says so, and `missions.undoRules` takes the change back. No client
 * has to announce it to get the notice.
 * `mission-thread-items`: the chat of a mission holds items of the kind `threads`. A client that does
 * not announce it gets a `notice` with the same words in place of each.
 * `mission-thread-names`: a name that a person gives to the session of a thread is also the title of
 * its part.
 * `mission-suggestions`: a person starts threads that the coordinator suggested, with
 * `missions.startThreads`, and changes the task of one before that, with `missions.changeTask`. The
 * chat of a mission holds `threads` items with the act `suggested`.
 * `mission-folder-asks`: the coordinator can ask for a folder outside of the mission for one thread,
 * as an ask with `folder`, and `missions.answer` takes the answer in `folder`.
 * `mission-library`: a mission keeps files for all its sessions, with the methods
 * `missions.library*`, the field `library` of the entity `mission`, the source of a mission's file in
 * `media.read`, and `asFile` in `attachments.upload`. No client has to announce it.
 * `mission-names`: `missions.create` needs only a name. In a mission of a client that announces it, or
 * of one with only a name, the coordinator is silent until the person writes, except in the first one
 * of the computer.
 * `mission-pause`: a mission can be paused, with the methods `missions.pause`, `missions.goOn` and
 * `missions.tellNews` and the fields `pausedAt`, `cutOff` and `newsWaiting`.
 * `mission-limits`: a mission keeps whether its sessions go on by themselves after a usage limit, as
 * `continueAfterLimit`.
 * `mission-moves`: a person makes a session a thread of a mission, with `missions.addSession`, and
 * takes it out again, with `missions.takeOut`. The chat of a mission holds `threads` items with the
 * acts `moved` and `left`.
 * `mission-kept-files`: a memory file that `missions.writeFile` removes is kept in the database.
 * `mission-messages`: missions write to each other after a yes of the person, and each keeps whether
 * it takes part, as `projectMessages`.
 * `mission-restart`: a person starts the agent of a coordinator again, with
 * `missions.restartCoordinator`, and the field `silentSince` of the entity `mission` says when a
 * coordinator that works has given no sign for a while.
 * `custom-limits`: it checks and reads one private HTTP limit source on this computer.
 * `usage-pricing` supports modelAliases, changed.modelAliases, speed costs and personal price labels.
 * `usage-choice`: it reads usage outside Whaleshark only of the agents that `usageSources` allows,
 * takes `changed.usageSources`, and lists what can be read with `usage.sources`.
 * `schedule-delivery`: the `self` target of a schedule takes `delivery`, to join the running turn or to
 * start the agent anew for each run.
 * `git-text-rules`: commits and pull requests are written as the person says, with the settings
 * `gitTextStyle`, `gitTextRules`, `pullRequestTemplate` and `dropAgentCredit`, and with `gitText` in
 * `projects.setChoices` for one project.
 * `session-title-instructions`: `titleInstructions` in `settings.update` and `projects.setChoices`
 * guides automatic and requested session titles. A nonblank folder value replaces the computer's.
 * `agent-browser-access`: settings and folder choices can set local agent access to Browser.
 * `browserScreenshot`: with `browserOpen`, the desktop can capture the agent's page by document.
 * `browserPreview`: the desktop can share a page at a chosen size and colour scheme.
 * `browserFilm`: with `browserActions` also in use, it may ask the client to film the browser that is
 * shared for use, with the client method `browser.film`.
 * `browserOpen`: with `browserActions`, the app can open an isolated page for the session's agent
 * with `browser.open` and release control of it with `browser.release`.
 */
export const serverFeatures: readonly string[] = [
  acpOffersFeature,
  customAcpFeature,
  acpDownloadsFeature,
  acpDetailsFeature,
  acpUpdateTargetFeature,
  agentDesktopsFeature,
  desktopControlFeature,
  desktopPasteFeature,
  desktopVideoFeature,
  "dictation",
  "portForwardStreams",
  portForwardFamilyFeature,
  "schedule-checks",
  "clientRequests",
  "browserActions",
  browserFilmFeature,
  browserOpenFeature,
  browserScreenshotFeature,
  browserPreviewFeature,
  "project-icons",
  faviconFeature,
  "dictation-engines",
  "dictation-corrections",
  "short-text-writers",
  "dictation-options",
  "checked-word-edits",
  voiceRepliesFeature,
  questionFieldStartFeature,
  "audio-attachments",
  "large-attachments",
  "favorites",
  "read-aloud",
  "automation-notifications",
  "session-links",
  "git-stop",
  "phones",
  phoneSignOutFeature,
  "phone-names",
  "visualChecks",
  "grown-items",
  timelineFindFeature,
  "timeline-edits",
  agentFieldsFeature,
  phoneDoorFeature,
  forgeSignInFeature,
  forgeToolFeature,
  forgeCommentKindFeature,
  forgeStartRemoteFeature,
  forgeComparisonFeature,
  forgeConfirmationFeature,
  forgeIssueVersionFeature,
  forgeRevertFeature,
  forgeStackMergeFeature,
  forgeCheckRunFeature,
  forgeSinceLookFeature,
  savedSettingsFeature,
  sessionPinOrderFeature,
  keptFiltersFeature,
  newFolderFeature,
  firstCommitFeature,
  noFolderFeature,
  otherComputersFeature,
  gitSwitchFeature,
  gitCreateBranchFeature,
  gitFoldersFeature,
  gitTurnChangesFeature,
  gitCommitsFeature,
  gitBranchReviewFeature,
  gitCommitLookupFeature,
  gitWhitespaceOnlyFeature,
  "git-auto-stage",
  "pull-publish-expected",
  gitInitFeature,
  gitStatusPagesFeature,
  putOnGitHubFeature,
  gitPushExpectedFeature,
  gitCommitCheckoutFeature,
  gitCommitIndexFeature,
  gitPushCheckoutFeature,
  gitPushHooksFeature,
  "review-requests",
  "pull-chains",
  gitHubRepositoriesFeature,
  cloneDetailsFeature,
  "github-run-approval",
  hubFeature,
  hubMcpFeature,
  hubMcpMovesFeature,
  hubDevicesFeature,
  computerLinksFeature,
  hubReachFeature,
  imageReadFeature,
  sessionPortsFeature,
  sessionServersFeature,
  recordFeature,
  diagnosticsFeature,
  queueEditsFeature,
  queueRevisionsFeature,
  queueActionRevisionsFeature,
  heldMessagesFeature,
  queuedFileReuseFeature,
  modelComparisonFeature,
  messageKeysFeature,
  messageSecretsFeature,
  changedVariablesFeature,
  changedSettingsFeature,
  changedQuickRepliesFeature,
  replaceVariableFeature,
  queueActionsFeature,
  recordReceiverFeature,
  guestsFeature,
  guestNoticesFeature,
  guestLoansFeature,
  webhooksFeature,
  webhookDeliveriesFeature,
  guestsOutsideFeature,
  changeNoticesFeature,
  conversationSearchFeature,
  projectConversationSearchFeature,
  missionConversationSearchFeature,
  sessionSearchFeature,
  speechRecommendationFeature,
  folderApprovalsFeature,
  answerAttachmentsFeature,
  questionLimitsFeature,
  sayInsteadFeature,
  subagentStepsFeature,
  backgroundRequestsFeature,
  sharedProjectsFeature,
  composerReferencesFeature,
  sideChatsFeature,
  sideChatListFeature,
  quickRepliesFeature,
  replaceSideChatFeature,
  sideChatKeysFeature,
  terminalReadFeature,
  terminalOpenPageFeature,
  devicesFeature,
  deviceTestControlsFeature,
  deviceHelperSettingsFeature,
  deviceInputFeature,
  devicePauseFeature,
  deviceUseFeature,
  deviceStartFeature,
  deviceMakeFeature,
  devicePhonesFeature,
  devicePairFeature,
  deviceToolsFeature,
  buildsFeature,
  buildFilesFeature,
  proofsFeature,
  fileNamesFeature,
  linkedFileReadFeature,
  fileViewsFeature,
  mediaFeature,
  cancelUploadFeature,
  goOnFeature,
  sessionsGoOnFeature,
  projectPlacesFeature,
  projectRelocationFeature,
  sessionFolderRecoveryFeature,
  sessionFolderMoveFeature,
  skillsFeature,
  skillTextFeature,
  projectChoicesFeature,
  folderAgentsFeature,
  folderCustomIconsFeature,
  projectRemovalCountFeature,
  folderCommandsFeature,
  repositoryDefaultsFeature,
  commandPagesFeature,
  worktreeRestoreFeature,
  copilotOptionsFeature,
  worktreeCacheCleanupFeature,
  worktreePreparationFeature,
  worktreeSetupFeature,
  worktreeSetupWaitFeature,
  worktreeArchiveCommandFeature,
  folderPinsFeature,
  folderOrderFeature,
  folderArchiveFeature,
  goingBackFeature,
  guardedEditsFeature,
  quotePlacesFeature,
  keepRunsFeature,
  checkedSessionActionsFeature,
  checkedReadsFeature,
  restorePinFeature,
  manualWakeFeature,
  checkedSessionListWritesFeature,
  suggestNameFeature,
  sessionMoveFeature,
  moveHistoryFeature,
  moveProposalsFeature,
  moveSettingsFeature,
  deleteSessionFeature,
  privateFilesFeature,
  deleteSessionWorktreeFeature,
  missionsFeature,
  missionEditsFeature,
  missionLooksFeature,
  missionThreadsFeature,
  missionUsageFeature,
  missionThreadEditsFeature,
  missionRuleChangesFeature,
  missionThreadItemsFeature,
  missionThreadNamesFeature,
  missionSuggestionsFeature,
  missionFolderAsksFeature,
  missionNoticesFeature,
  missionLibraryFeature,
  missionNamesFeature,
  missionPauseFeature,
  missionLimitsFeature,
  missionMovesFeature,
  missionKeptFilesFeature,
  missionMessagesFeature,
  missionRestartFeature,
  mcpAppsFeature,
  mcpEditsFeature,
  mcpCommandStartupFeature,
  mcpAgentAddFeature,
  startAnewFeature,
  restartAgentFeature,
  computerUseFeature,
  computerProcessesFeature,
  agentLaunchFeature,
  agentUpdatesFeature,
  agentUpdateChecksFeature,
  archiveAfterMergeFeature,
  automaticArchiveFeature,
  resetIdFeature,
  cliConversationsFeature,
  usageChoiceFeature,
  customLimitsFeature,
  usagePricingFeature,
  scheduleDeliveryFeature,
  gitTextRulesFeature,
  gitAutoPullFeature,
  sessionTitleInstructionsFeature,
  "pi-extension-ui",
  "pi-fast",
  windowsShellFeature,
  agentBrowserAccessFeature,
];

/** Whether two peers can talk: only their major versions are compared. */
export function compatible(
  ours: Pick<Hello, "protocol">,
  theirs: Pick<Hello, "protocol">,
): boolean {
  return ours.protocol === theirs.protocol;
}

/**
 * The feature flags in use on a connection: those both hellos announced, in the order of `ours`.
 * A flag only one side announced, such as one this side does not know, is not in use.
 */
export function featuresInUse(
  ours: Pick<Hello, "features">,
  theirs: Pick<Hello, "features">,
): string[] {
  const announced = new Set(theirs.features);
  return [...new Set(ours.features)].filter((feature) => announced.has(feature));
}
