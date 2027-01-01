package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.connection.Upload
import io.github.wilsonwan.whaleshark.protocol.ACP_OFFERS
import io.github.wilsonwan.whaleshark.protocol.AGENT_UPDATE_CHECKS
import io.github.wilsonwan.whaleshark.protocol.ANSWER_ATTACHMENTS
import io.github.wilsonwan.whaleshark.protocol.Answer
import io.github.wilsonwan.whaleshark.protocol.AppOperation
import io.github.wilsonwan.whaleshark.protocol.ArchivePlace
import io.github.wilsonwan.whaleshark.protocol.Attachment
import io.github.wilsonwan.whaleshark.protocol.Base
import io.github.wilsonwan.whaleshark.protocol.COPILOT_OPTIONS
import io.github.wilsonwan.whaleshark.protocol.Delivery
import io.github.wilsonwan.whaleshark.protocol.FOLDER_APPROVALS
import io.github.wilsonwan.whaleshark.protocol.FavoriteModel
import io.github.wilsonwan.whaleshark.protocol.FileTarget
import io.github.wilsonwan.whaleshark.protocol.ForgeChange
import io.github.wilsonwan.whaleshark.protocol.ForgeRepository
import io.github.wilsonwan.whaleshark.protocol.ForgeWrites
import io.github.wilsonwan.whaleshark.protocol.GitComparison
import io.github.wilsonwan.whaleshark.protocol.GitSide
import io.github.wilsonwan.whaleshark.protocol.ImageSource
import io.github.wilsonwan.whaleshark.protocol.LINKED_FILE_READ
import io.github.wilsonwan.whaleshark.protocol.MESSAGE_KEYS
import io.github.wilsonwan.whaleshark.protocol.MESSAGE_SECRETS
import io.github.wilsonwan.whaleshark.protocol.McpMethods
import io.github.wilsonwan.whaleshark.protocol.MediaSource
import io.github.wilsonwan.whaleshark.protocol.MessageSecret
import io.github.wilsonwan.whaleshark.protocol.ModelsRefresh
import io.github.wilsonwan.whaleshark.protocol.PROJECT_REMOVAL_COUNT
import io.github.wilsonwan.whaleshark.protocol.PermissionMode
import io.github.wilsonwan.whaleshark.protocol.Phones
import io.github.wilsonwan.whaleshark.protocol.ProjectTrust
import io.github.wilsonwan.whaleshark.protocol.QUEUE_ACTION_REVISIONS
import io.github.wilsonwan.whaleshark.protocol.QUICK_REPLIES
import io.github.wilsonwan.whaleshark.protocol.QUOTE_PLACES
import io.github.wilsonwan.whaleshark.protocol.QuoteLink
import io.github.wilsonwan.whaleshark.protocol.RESTART_AGENT
import io.github.wilsonwan.whaleshark.protocol.ReportRange
import io.github.wilsonwan.whaleshark.protocol.RequestDetails
import io.github.wilsonwan.whaleshark.protocol.SESSION_SERVERS
import io.github.wilsonwan.whaleshark.protocol.SKILL_TEXT
import io.github.wilsonwan.whaleshark.protocol.SessionCall
import io.github.wilsonwan.whaleshark.protocol.SessionRequest
import io.github.wilsonwan.whaleshark.protocol.SettingsChange
import io.github.wilsonwan.whaleshark.protocol.StartedFrom
import io.github.wilsonwan.whaleshark.protocol.StatusCursor
import io.github.wilsonwan.whaleshark.protocol.TitleEndpoint
import io.github.wilsonwan.whaleshark.protocol.UsageGroup
import io.github.wilsonwan.whaleshark.protocol.WORKTREE_PREPARATION
import io.github.wilsonwan.whaleshark.protocol.WorkChoice
import io.github.wilsonwan.whaleshark.protocol.addFavorite as favoriteAdd
import io.github.wilsonwan.whaleshark.protocol.answerRequest
import io.github.wilsonwan.whaleshark.protocol.answerSecret
import io.github.wilsonwan.whaleshark.protocol.archiveSession
import io.github.wilsonwan.whaleshark.protocol.archivedSessions
import io.github.wilsonwan.whaleshark.protocol.attachmentLimits
import io.github.wilsonwan.whaleshark.protocol.cancelWorktreeSetup as cancelSetupCall
import io.github.wilsonwan.whaleshark.protocol.changeSettings as settingsCall
import io.github.wilsonwan.whaleshark.protocol.checkTitleApi
import io.github.wilsonwan.whaleshark.protocol.compactSession
import io.github.wilsonwan.whaleshark.protocol.computerProcesses
import io.github.wilsonwan.whaleshark.protocol.computerUse
import io.github.wilsonwan.whaleshark.protocol.customLimits as customLimitsCall
import io.github.wilsonwan.whaleshark.protocol.diagnosticsReport
import io.github.wilsonwan.whaleshark.protocol.editQueuedMessage
import io.github.wilsonwan.whaleshark.protocol.exportRecord as exportCall
import io.github.wilsonwan.whaleshark.protocol.fetchTimeline
import io.github.wilsonwan.whaleshark.protocol.findFiles
import io.github.wilsonwan.whaleshark.protocol.findTimeline
import io.github.wilsonwan.whaleshark.protocol.getPullRequest
import io.github.wilsonwan.whaleshark.protocol.getSessions
import io.github.wilsonwan.whaleshark.protocol.gitBranchChanges
import io.github.wilsonwan.whaleshark.protocol.gitCommits
import io.github.wilsonwan.whaleshark.protocol.gitDiff as diffCall
import io.github.wilsonwan.whaleshark.protocol.gitInit
import io.github.wilsonwan.whaleshark.protocol.gitStatus as statusCall
import io.github.wilsonwan.whaleshark.protocol.gitTurnChanges
import io.github.wilsonwan.whaleshark.protocol.gitTurnDiff
import io.github.wilsonwan.whaleshark.protocol.goOnAfterLimit
import io.github.wilsonwan.whaleshark.protocol.iconChoices as iconChoicesCall
import io.github.wilsonwan.whaleshark.protocol.keepSession
import io.github.wilsonwan.whaleshark.protocol.listAgents
import io.github.wilsonwan.whaleshark.protocol.listBases
import io.github.wilsonwan.whaleshark.protocol.listCommands
import io.github.wilsonwan.whaleshark.protocol.listCopilotAgents
import io.github.wilsonwan.whaleshark.protocol.listFiles
import io.github.wilsonwan.whaleshark.protocol.listFolders
import io.github.wilsonwan.whaleshark.protocol.listModels
import io.github.wilsonwan.whaleshark.protocol.listPages
import io.github.wilsonwan.whaleshark.protocol.listPorts
import io.github.wilsonwan.whaleshark.protocol.listSkills
import io.github.wilsonwan.whaleshark.protocol.locateFiles as locateCall
import io.github.wilsonwan.whaleshark.protocol.markRead as readMark
import io.github.wilsonwan.whaleshark.protocol.markUnread as unreadMark
import io.github.wilsonwan.whaleshark.protocol.matches
import io.github.wilsonwan.whaleshark.protocol.moveQueuedMessage
import io.github.wilsonwan.whaleshark.protocol.pinSession
import io.github.wilsonwan.whaleshark.protocol.prepareWorktree
import io.github.wilsonwan.whaleshark.protocol.projectIcon as projectIconCall
import io.github.wilsonwan.whaleshark.protocol.projectRemoval as removalCall
import io.github.wilsonwan.whaleshark.protocol.readFile
import io.github.wilsonwan.whaleshark.protocol.readImage
import io.github.wilsonwan.whaleshark.protocol.readLinkedFile
import io.github.wilsonwan.whaleshark.protocol.readMedia
import io.github.wilsonwan.whaleshark.protocol.readPage
import io.github.wilsonwan.whaleshark.protocol.readQueue
import io.github.wilsonwan.whaleshark.protocol.readSkill
import io.github.wilsonwan.whaleshark.protocol.releaseWorktree
import io.github.wilsonwan.whaleshark.protocol.removeFavorite as favoriteRemove
import io.github.wilsonwan.whaleshark.protocol.removeProject as projectRemove
import io.github.wilsonwan.whaleshark.protocol.removeTitleKey
import io.github.wilsonwan.whaleshark.protocol.renameSession
import io.github.wilsonwan.whaleshark.protocol.restartAgent as agentRestart
import io.github.wilsonwan.whaleshark.protocol.restorePage
import io.github.wilsonwan.whaleshark.protocol.restoreQueuedMessage
import io.github.wilsonwan.whaleshark.protocol.retryWorktreeSetup as retrySetupCall
import io.github.wilsonwan.whaleshark.protocol.searchConversations as searchCall
import io.github.wilsonwan.whaleshark.protocol.searchFiles
import io.github.wilsonwan.whaleshark.protocol.sendMessage
import io.github.wilsonwan.whaleshark.protocol.sendQueuedMessage
import io.github.wilsonwan.whaleshark.protocol.sendWithSecrets
import io.github.wilsonwan.whaleshark.protocol.setMode as modeChange
import io.github.wilsonwan.whaleshark.protocol.setModel as modelChange
import io.github.wilsonwan.whaleshark.protocol.setProjectApart
import io.github.wilsonwan.whaleshark.protocol.setProjectSecret
import io.github.wilsonwan.whaleshark.protocol.setProjectTrust
import io.github.wilsonwan.whaleshark.protocol.setTitleKey
import io.github.wilsonwan.whaleshark.protocol.setupAfterCleanup as setupAfterCleanupCall
import io.github.wilsonwan.whaleshark.protocol.snoozeSession
import io.github.wilsonwan.whaleshark.protocol.spendReset as resetCall
import io.github.wilsonwan.whaleshark.protocol.startSession
import io.github.wilsonwan.whaleshark.protocol.stopBackground as backgroundStop
import io.github.wilsonwan.whaleshark.protocol.stopPort as portStop
import io.github.wilsonwan.whaleshark.protocol.stopProcess as processStop
import io.github.wilsonwan.whaleshark.protocol.stopSession
import io.github.wilsonwan.whaleshark.protocol.stopSubagent as subagentStop
import io.github.wilsonwan.whaleshark.protocol.suggestName
import io.github.wilsonwan.whaleshark.protocol.switchAgent as agentSwitch
import io.github.wilsonwan.whaleshark.protocol.titleApiState
import io.github.wilsonwan.whaleshark.protocol.unqueueMessage
import io.github.wilsonwan.whaleshark.protocol.updateIdentity
import io.github.wilsonwan.whaleshark.protocol.usageLimits as limitsCall
import io.github.wilsonwan.whaleshark.protocol.usageReport as reportCall
import io.github.wilsonwan.whaleshark.protocol.usageSources as sourcesCall
import io.github.wilsonwan.whaleshark.protocol.validAttachments
import io.github.wilsonwan.whaleshark.protocol.validMessage
import io.github.wilsonwan.whaleshark.protocol.validSecret
import io.github.wilsonwan.whaleshark.protocol.watchPullRequest
import io.github.wilsonwan.whaleshark.protocol.worktreeDetails as worktreeDetailsCall
import io.github.wilsonwan.whaleshark.protocol.worktreeFolder as worktreeFolderCall
import io.github.wilsonwan.whaleshark.protocol.worktreeSetup as worktreeSetupCall
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Failure
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Success
import java.io.InputStream
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.plus
import kotlinx.coroutines.withContext

class UploadRefused(val failure: Failure) : Exception()

sealed interface StartResult {
    data class Started(val id: String, val sendFailure: Failure?) : StartResult

    data class Refused(val failure: Failure) : StartResult

    data class Uncertain(val failure: Failure) : StartResult
}

/** One instance per machine. Cancelling [scope] stops its subscriptions and pending reads. */
class SessionActions(
    link: MachineLink,
    machine: () -> String,
    scope: CoroutineScope,
    worker: CoroutineDispatcher = Dispatchers.Default,
    random: () -> Double = Math::random,
    log: (String) -> Unit = {},
) {
    suspend fun phones(connection: Connected) =
        withContext(dispatcher) {
            if (Phones.FEATURE !in connection.features) client.disconnected()
            else client.call(Phones.subscribe(), writeOn = connection)
        }

    suspend fun removePhone(connection: Connected, id: String) =
        withContext(dispatcher) {
            if (client.online !== connection || Phones.FEATURE !in connection.features)
                client.disconnected()
            else client.call(Phones.remove(id), writeOn = connection)
        }

    suspend fun signOutOthers(connection: Connected) =
        withContext(dispatcher) {
            when {
                client.online !== connection -> client.disconnected()
                Phones.SIGN_OUT !in connection.features ->
                    Failure("Update the server to sign out other devices.")
                else -> client.call(Phones.signOutOthers(), writeOn = connection)
            }
        }

    suspend fun pullRequest(connection: Connected, id: String, eligible: () -> Boolean) =
        withContext(dispatcher) {
            if (!eligible() || client.online !== connection) client.disconnected()
            else
                kotlinx.coroutines.withTimeoutOrNull(45_000L) {
                    client.call(
                        getPullRequest(id),
                        writeOn = connection,
                    )
                } ?: Failure("The PR reading timed out.")
        }

    suspend fun <T> forge(connection: Connected, call: SessionCall<T>, eligible: () -> Boolean) =
        withContext(dispatcher) {
            require(call.method.name.startsWith("forge.") && call.method !in ForgeWrites.methods)
            if (!eligible() || client.online !== connection) client.disconnected()
            else
                kotlinx.coroutines.withTimeoutOrNull(
                    if (call.method.name in setOf("forge.log", "forge.logSearch")) 135_000L
                    else 45_000L
                ) {
                    client.call(call, writeOn = connection)
                } ?: Failure("The forge request timed out.")
        }

    /** Waits up to [timeout] for the answer. After that it is not known what the server did. */
    suspend fun <T> mcp(
        connection: Connected,
        call: SessionCall<T>,
        timeout: Duration = 45.seconds,
    ): SessionResult<T> =
        withContext(dispatcher) {
            require(call.method in McpMethods.all)
            kotlinx.coroutines.withTimeoutOrNull(timeout) {
                client.call(call, writeOn = connection)
            } ?: Failure("The server did not answer in time.", replyLost = true)
        }

    suspend fun <T> webhooks(connection: Connected, call: SessionCall<T>) =
        withContext(dispatcher) {
            require(call.method.name.startsWith("webhooks."))
            client.call(call, writeOn = connection)
        }

    suspend fun <T> schedules(connection: Connected, call: SessionCall<T>) =
        withContext(dispatcher) {
            require(call.method.name.startsWith("schedules."))
            client.call(call, writeOn = connection)
        }

    suspend fun <T> missions(connection: Connected, call: SessionCall<T>) =
        withContext(dispatcher) {
            require(call.method.name.startsWith("missions."))
            client.call(call, writeOn = connection)
        }

    suspend fun <T> links(connection: Connected, call: SessionCall<T>) =
        withContext(dispatcher) {
            require(call.method.name in setOf("links.list", "links.refresh", "links.get"))
            kotlinx.coroutines.withTimeoutOrNull(
                if (call.method.name == "links.refresh") 135_000L else 45_000L
            ) {
                client.call(call, writeOn = connection)
            } ?: Failure("Reading what is linked timed out.")
        }

    private val client = SessionClient(link, machine)
    private val dispatcher = worker.limitedParallelism(1)
    private val owner = scope + dispatcher
    val dictation = DictationCalls(client, dispatcher)
    val readAloud = ReadAloudCalls(client, dispatcher)
    val terminals = TerminalCalls(client, dispatcher)
    val devices = DeviceCalls(client, dispatcher, terminals::transfer)
    val builds = BuildCalls(client, dispatcher, terminals::transfer)
    val proofs = ProofCalls(client, dispatcher, terminals::transfer)
    val sideChats = SideChatCalls(client, dispatcher)
    val goingBack = GoingBackCalls(client, dispatcher)
    private val timelines = Timelines(client, owner, dispatcher, random, log)
    private val requests = RequestDetailsStore(client, owner, timelines)
    private val starting = AtomicBoolean()
    private val invalidText = Failure("Enter a message of 1 to 100,000 characters.")

    suspend fun upload(
        connection: Connected,
        name: String,
        size: Long,
        open: () -> InputStream,
        asFile: Boolean = false,
        progress: (Long) -> Unit,
    ): SessionResult<Attachment> =
        withContext(dispatcher) {
            if (client.online !== connection) return@withContext client.disconnected()
            try {
                val limits = attachmentLimits(if (asFile) emptyList() else connection.features)
                if (size !in 0L..limits.file.toLong())
                    return@withContext Failure("$name exceeds ${limits.file / 1048576} MiB.")
                client.upload(connection, Upload(name, size, open, asFile, progress))
            } catch (e: UploadRefused) {
                e.failure
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                Failure("Could not read the attachment. Attach the file again.")
            }
        }

    /** Without [measured] the time it takes does not count as opening a session. */
    suspend fun open(session: String, measured: Boolean = true) =
        withContext(dispatcher) { timelines.open(session, measured) }

    /** Drops the timelines that were left. */
    suspend fun forgetLeft() = withContext(dispatcher) { timelines.forgetLeft() }

    /**
     * The page of the conversation right before [before], or the last one, apart from what an open
     * store holds.
     */
    suspend fun timelineFind(connection: Connected, session: String, query: String, before: Long?) =
        withContext(dispatcher) {
            client.call(findTimeline(session, query, before), waitForSlotOn = connection)
        }

    suspend fun timelinePage(connection: Connected, session: String, before: Long?) =
        withContext(dispatcher) {
            client.call(fetchTimeline(session, before), waitForSlotOn = connection)
        }

    suspend fun archived(connection: Connected, before: ArchivePlace?, query: String?) =
        withContext(dispatcher) {
            client.call(archivedSessions(before, query), writeOn = connection)
        }

    suspend fun searchConversations(connection: Connected, query: String, project: String?) =
        withContext(dispatcher) {
            client.call(searchCall(query, project), writeOn = connection)
        }

    suspend fun get(connection: Connected, ids: List<String>) =
        withContext(dispatcher) { client.call(getSessions(ids), writeOn = connection) }

    suspend fun pages(connection: Connected, session: String) =
        withContext(dispatcher) { client.call(listPages(session), writeOn = connection) }

    /** Reads the newest version unless [version] names another. */
    suspend fun page(
        connection: Connected,
        session: String,
        page: String,
        version: Long? = null,
    ) =
        withContext(dispatcher) {
            client.call(readPage(session, page, version), writeOn = connection)
        }

    suspend fun goBack(connection: Connected, session: String, page: String, version: Long) =
        withContext(dispatcher) {
            client.call(restorePage(session, page, version), writeOn = connection)
        }

    suspend fun <T> setup(connection: Connected, call: SessionCall<T>, eligible: () -> Boolean) =
        withContext(dispatcher) {
            if (connection !== client.online || !eligible()) return@withContext null
            val result = client.call(call, writeOn = connection)
            if (result !is Failure || ("text" !in call.params && "provider" !in call.params)) result
            else {
                val message =
                    when (result.code) {
                        "setup_busy" -> "Another setup is running."
                        "session_busy" -> "A session is busy. Try again when it finishes."
                        "invalid_params" -> "Check the setup details."
                        "unknown_agent",
                        "unsupported",
                        "agent_unavailable" -> "This action is unavailable."
                        "not_allowed",
                        "not_found" -> "This run is no longer under your control."
                        else -> null
                    }
                Failure(
                    message ?: "The setup request failed.",
                    result.code.takeIf { message != null },
                    result.replyLost,
                )
            }
        }

    suspend fun titleApi(connection: Connected) =
        withContext(dispatcher) { client.call(titleApiState(), writeOn = connection) }

    suspend fun agents(connection: Connected? = null, checkUpdates: Boolean = false) =
        withContext(dispatcher) {
            val check =
                checkUpdates && connection != null && AGENT_UPDATE_CHECKS in connection.features
            client.call(listAgents(check), writeOn = connection)
        }

    suspend fun queue(connection: Connected, session: String) =
        withContext(dispatcher) { client.call(readQueue(session), writeOn = connection) }

    suspend fun commands(connection: Connected, session: String) =
        withContext(dispatcher) { client.call(listCommands(session), writeOn = connection) }

    suspend fun skills(connection: Connected, agent: String, target: FileTarget) =
        withContext(dispatcher) { client.call(listSkills(agent, target), writeOn = connection) }

    suspend fun skillText(
        connection: Connected,
        agent: String,
        target: FileTarget,
        name: String,
    ): SessionResult<String> =
        withContext(dispatcher) {
            if (SKILL_TEXT !in connection.features)
                return@withContext Failure("This server cannot insert skill text.", "unsupported")
            client.call(readSkill(agent, target, name), writeOn = connection)
        }

    suspend fun listing(
        connection: Connected,
        session: String,
        path: String,
        beforeCall: () -> Boolean = { true },
    ) =
        withContext(dispatcher) {
            if (!beforeCall()) return@withContext null
            client.call(listFiles(FileTarget.Session(session), path), writeOn = connection)
        }

    suspend fun read(
        connection: Connected,
        session: String,
        path: String,
        offset: Long?,
        known: String?,
        linkedItem: String? = null,
        beforeCall: () -> Boolean = { true },
    ) =
        withContext(dispatcher) {
            if (!beforeCall()) return@withContext null
            if (linkedItem != null && LINKED_FILE_READ !in connection.features)
                return@withContext Failure("This server cannot open this file.", "unsupported")
            client.call(
                if (linkedItem != null) readLinkedFile(session, linkedItem, path, offset, known)
                else readFile(FileTarget.Session(session), path, offset, known),
                writeOn = connection,
            )
        }

    suspend fun search(
        connection: Connected,
        session: String,
        path: String,
        query: String,
        regex: Boolean,
        caseSensitive: Boolean,
    ) =
        withContext(dispatcher) {
            client.call(
                searchFiles(FileTarget.Session(session), query, path, regex, caseSensitive),
                writeOn = connection,
            )
        }

    suspend fun files(
        connection: Connected,
        target: FileTarget,
        query: String,
        refresh: Boolean = false,
        folders: Boolean = false,
        beforeCall: () -> Boolean = { true },
    ) =
        withContext(dispatcher) {
            if (beforeCall())
                client.call(findFiles(target, query, refresh, folders), writeOn = connection)
            else null
        }

    /** The file that each of [names] means in the session's folder, or null for none. */
    suspend fun locateFiles(connection: Connected, session: String, names: List<String>) =
        withContext(dispatcher) {
            client.call(locateCall(FileTarget.Session(session), names), writeOn = connection)
        }

    suspend fun usageReport(
        connection: Connected,
        since: Long,
        until: Long,
        buckets: List<Long>,
        by: UsageGroup,
        agent: String?,
        offset: Long,
    ) =
        withContext(dispatcher) {
            client.call(
                reportCall(since, until, buckets, by, agent, offset),
                writeOn = connection,
            )
        }

    suspend fun customLimits(connection: Connected, refresh: Boolean) =
        withContext(dispatcher) { client.call(customLimitsCall(refresh), writeOn = connection) }

    suspend fun usageLimits(connection: Connected, refresh: Boolean) =
        withContext(dispatcher) {
            client.call(limitsCall(refresh, scoped = true), writeOn = connection)
        }

    suspend fun usageSources(connection: Connected) =
        withContext(dispatcher) { client.call(sourcesCall(), writeOn = connection) }

    suspend fun spendReset(
        connection: Connected,
        agent: String,
        accountKey: String,
        resetId: String,
        handle: String?,
    ) =
        withContext(dispatcher) {
            kotlinx.coroutines.withTimeoutOrNull(120.seconds) {
                client.call(resetCall(agent, accountKey, resetId, handle), writeOn = connection)
            } ?: Failure("The reset answer was lost.", replyLost = true)
        }

    suspend fun readProcesses(connection: Connected) =
        withContext(dispatcher) { client.call(computerProcesses(), writeOn = connection) }

    suspend fun stopProcess(connection: Connected, session: String, token: String, action: String) =
        withContext(dispatcher) {
            client.call(processStop(session, token, action), writeOn = connection)
        }

    suspend fun readComputerUse(connection: Connected) =
        withContext(dispatcher) { client.call(computerUse(), writeOn = connection) }

    suspend fun diagnostics(connection: Connected, range: ReportRange, zone: String) =
        withContext(dispatcher) {
            client.call(diagnosticsReport(range, zone), writeOn = connection)
        }

    suspend fun exportRecord(connection: Connected, hours: Int) =
        withContext(dispatcher) { client.call(exportCall(hours), writeOn = connection) }

    suspend fun startGit(connection: Connected, target: FileTarget) =
        withContext(dispatcher) { client.call(gitInit(target), writeOn = connection) }

    suspend fun gitStatus(connection: Connected, session: String, after: StatusCursor? = null) =
        withContext(dispatcher) {
            client.call(statusCall(FileTarget.Session(session), after), writeOn = connection)
        }

    suspend fun commits(
        connection: Connected,
        session: String,
        offset: Int,
        comparison: GitComparison? = null,
    ) =
        withContext(dispatcher) {
            client.call(gitCommits(session, offset, comparison), writeOn = connection)
        }

    suspend fun branchChanges(
        connection: Connected,
        session: String,
        commit: String? = null,
        comparison: GitComparison? = null,
        details: Boolean = false,
    ) =
        withContext(dispatcher) {
            client.call(
                gitBranchChanges(session, commit, comparison, details),
                writeOn = connection,
            )
        }

    suspend fun turnChanges(connection: Connected, session: String, turn: Long?) =
        withContext(dispatcher) {
            client.call(gitTurnChanges(session, turn), writeOn = connection)
        }

    suspend fun turnDiff(connection: Connected, session: String, turn: Long, path: String) =
        withContext(dispatcher) {
            client.call(gitTurnDiff(session, turn, path), writeOn = connection)
        }

    suspend fun gitDiff(
        connection: Connected,
        session: String,
        path: String,
        side: GitSide,
        oldPath: String?,
        commit: String? = null,
        comparison: GitComparison? = null,
    ) =
        withContext(dispatcher) {
            client.call(
                diffCall(FileTarget.Session(session), path, side, oldPath, commit, comparison),
                writeOn = connection,
            )
        }

    suspend fun copilotAgents(connection: Connected, target: FileTarget) =
        withContext(dispatcher) {
            require(COPILOT_OPTIONS in connection.features)
            client.call(listCopilotAgents(target), writeOn = connection)
        }

    suspend fun models(connection: Connected, agent: String, refresh: ModelsRefresh? = null) =
        withContext(dispatcher) { client.call(listModels(agent, refresh), writeOn = connection) }

    suspend fun projectIcon(connection: Connected, project: String, version: String?) =
        withContext(dispatcher) {
            client.call(projectIconCall(project, version), writeOn = connection)
        }

    suspend fun iconChoices(connection: Connected, project: String) =
        withContext(dispatcher) {
            client.call(iconChoicesCall(project), writeOn = connection)
        }

    suspend fun media(
        connection: Connected,
        source: MediaSource,
        offset: Long,
        length: Int,
        version: String?,
    ) =
        withContext(dispatcher) {
            client.call(readMedia(source, offset, length, version), waitForSlotOn = connection)
        }

    suspend fun image(
        connection: Connected,
        source: ImageSource,
        version: String? = null,
        offset: Int = 0,
    ) =
        withContext(dispatcher) {
            val svg =
                source is ImageSource.Reply ||
                    source is ImageSource.File && source.path.endsWith(".svg", ignoreCase = true)
            val call = readImage(source, version, offset, svg = svg)
            client.call(call, writeOn = connection)
        }

    suspend fun projectRemoval(connection: Connected, project: String) =
        withContext(dispatcher) { client.call(removalCall(project), writeOn = connection) }

    /** The ports that programs of [session] listen on. */
    suspend fun ports(connection: Connected, session: String) =
        withContext(dispatcher) { client.call(listPorts(session), writeOn = connection) }

    suspend fun stopPort(connection: Connected, session: String, stopToken: String) =
        withContext(dispatcher) {
            when {
                client.online !== connection -> client.disconnected()
                SESSION_SERVERS !in connection.features ->
                    Failure("Update the server to stop local programs.")
                else -> client.call(portStop(session, stopToken), writeOn = connection)
            }
        }

    suspend fun prepare(connection: Connected, project: String, base: Base, id: String) {
        if (WORKTREE_PREPARATION in connection.features)
            withContext(dispatcher) {
                client.call(prepareWorktree(project, base, id), writeOn = connection)
            }
    }

    suspend fun releasePreparation(connection: Connected, id: String) {
        if (WORKTREE_PREPARATION in connection.features)
            withContext(dispatcher) { client.call(releaseWorktree(id), writeOn = connection) }
    }

    suspend fun bases(connection: Connected, project: String) =
        withContext(dispatcher) { client.call(listBases(project), writeOn = connection) }

    suspend fun worktreeSetup(connection: Connected, session: String) =
        withContext(dispatcher) {
            client.call(worktreeSetupCall(session), writeOn = connection)
        }

    suspend fun cancelWorktreeSetup(connection: Connected, session: String, attempt: String) =
        withContext(dispatcher) {
            client.call(cancelSetupCall(session, attempt), writeOn = connection)
        }

    suspend fun setupAfterCleanup(connection: Connected, session: String, cleanup: String) =
        withContext(dispatcher) {
            client.call(setupAfterCleanupCall(session, cleanup), writeOn = connection)
        }

    suspend fun retryWorktreeSetup(connection: Connected, session: String, attempt: String) =
        withContext(dispatcher) {
            client.call(retrySetupCall(session, attempt), writeOn = connection)
        }

    suspend fun worktreeDetails(connection: Connected, session: String) =
        withContext(dispatcher) {
            client.call(worktreeDetailsCall(session), writeOn = connection)
        }

    suspend fun worktreeFolder(connection: Connected, session: String) =
        withContext(dispatcher) {
            client.call(worktreeFolderCall(session), writeOn = connection)
        }

    suspend fun folders(connection: Connected, path: String?, hidden: Boolean) =
        withContext(dispatcher) { client.call(listFolders(path, hidden), writeOn = connection) }

    /** Asks about clones, the repositories projects are, and where projects may come from. */
    suspend fun <T> clones(connection: Connected, call: SessionCall<T>) =
        withContext(dispatcher) {
            require(
                call.method.name.startsWith("clones.") ||
                    call.method.name in
                        setOf(
                            "projects.clone",
                            "projects.repositories",
                            "projects.bring",
                            "projects.places",
                            "projects.freeName",
                            "projects.toTrust",
                            "projects.missing",
                            "projects.relocate",
                        )
            )
            client.call(call, writeOn = connection)
        }

    suspend fun <T> changeProject(
        connection: Connected,
        call: SessionCall<T>,
        eligible: () -> Boolean,
    ) =
        withContext(dispatcher) {
            if (connection === client.online && eligible()) client.call(call, writeOn = connection)
            else null
        }

    suspend fun chooseComputer(connection: Connected, call: SessionCall<WorkChoice>) =
        withContext(dispatcher) { client.call(call, writeOn = connection) }

    suspend fun start(
        project: String,
        agent: String,
        text: String,
        mode: PermissionMode? = null,
        connection: Connected? = client.online,
        model: String? = null,
        thinkingLevel: String? = null,
        fast: Boolean = false,
        worktree: Base? = null,
        ultracode: Boolean = false,
        contextTier: String? = null,
        copilotAgent: String? = null,
        attachments: List<Attachment> = emptyList(),
        from: StartedFrom? = null,
        key: String? = null,
        secrets: List<MessageSecret> = emptyList(),
        acpOptions: Map<String, String> = emptyMap(),
        preparation: String? = null,
        onCreated: (String) -> Unit = {},
        projectCurrent: (String) -> Boolean = { true },
        eligible: () -> Boolean = { true },
    ): StartResult =
        withContext(dispatcher) {
            if (!validMessage(text, attachments.isNotEmpty()))
                return@withContext StartResult.Refused(invalidText)
            if (!validAttachments(attachments, attachmentLimits(connection?.features.orEmpty())))
                return@withContext StartResult.Refused(Failure("Check the message attachments."))
            if (!starting.compareAndSet(false, true))
                return@withContext StartResult.Refused(Failure("A session is already starting."))
            try {
                if (connection == null || connection !== client.online)
                    return@withContext StartResult.Refused(client.disconnected())
                if (!eligible() || (acpOptions.isNotEmpty() && ACP_OFFERS !in connection.features))
                    return@withContext StartResult.Refused(
                        Failure("Check the session choices and try again.")
                    )
                when (
                    val result =
                        client.call(
                            startSession(
                                project,
                                agent,
                                mode,
                                model,
                                thinkingLevel,
                                fast,
                                worktree,
                                ultracode,
                                from,
                                contextTier.takeIf { COPILOT_OPTIONS in connection.features },
                                copilotAgent.takeIf { COPILOT_OPTIONS in connection.features },
                                acpOptions,
                                preparation.takeIf { WORKTREE_PREPARATION in connection.features },
                            ),
                            writeOn = connection,
                        )
                ) {
                    is Failure ->
                        if (result.replyLost) StartResult.Uncertain(result)
                        else StartResult.Refused(result)
                    is Success -> {
                        val id = result.value.id
                        onCreated(id)
                        val sent =
                            when {
                                connection !== client.online -> client.disconnected()
                                !projectCurrent(result.value.data.project) ->
                                    Failure(
                                        "The folder of the session changed. Check the session before sending."
                                    )
                                attachments.isNotEmpty() && !eligible() ->
                                    Failure(
                                        "Check the session choices before sending the first message."
                                    )
                                else ->
                                    Writes(connection)
                                        .send(
                                            id,
                                            text,
                                            attachments = attachments,
                                            secrets = secrets,
                                            key =
                                                key.takeIf {
                                                    secrets.isNotEmpty() ||
                                                        MESSAGE_KEYS in connection.features
                                                },
                                        )
                            }
                        StartResult.Started(id, sent as? Failure)
                    }
                }
            } finally {
                starting.set(false)
            }
        }

    suspend fun requestDetails(session: String, summary: SessionRequest) =
        withContext(dispatcher) { requests.read(session, summary) }

    suspend fun send(session: String, text: String) = write { send(session, text) }

    suspend fun stop(session: String) = write { stop(session) }

    suspend fun setMode(session: String, mode: PermissionMode) = write { setMode(session, mode) }

    suspend fun answer(session: String, request: SessionRequest, answer: Answer) = write {
        answer(session, request, answer)
    }

    private suspend fun write(
        action: suspend Writes.() -> SessionResult<Unit>
    ): SessionResult<Unit> {
        val source = client.online ?: return client.disconnected()
        return write(source, action) ?: client.disconnected()
    }

    /** Runs [action] on the session worker. A null result means no call was sent. */
    suspend fun <T> write(
        connection: Connected,
        action: suspend Writes.() -> SessionResult<T>?,
    ): SessionResult<T>? =
        withContext(dispatcher) {
            if (connection === client.online) Writes(connection).action() else null
        }

    inner class Writes internal constructor(private val connection: Connected) {
        suspend fun watch(
            id: String,
            repository: ForgeRepository,
            number: Long,
            on: Boolean,
        ) =
            kotlinx.coroutines.withTimeoutOrNull(45_000L) {
                client.call(
                    watchPullRequest(
                        id,
                        repository,
                        number,
                        on,
                    ),
                    writeOn = connection,
                )
            } ?: Failure("The watch request timed out.", replyLost = true)

        suspend fun <T> changeLinks(call: SessionCall<T>): SessionResult<T> {
            require(call.method.name in setOf("links.add", "links.remove"))
            return kotlinx.coroutines.withTimeoutOrNull(45_000L) {
                client.call(call, writeOn = connection)
            } ?: Failure("The change to what is linked timed out.", replyLost = true)
        }

        suspend fun <T : ForgeChange> forgeWrite(call: SessionCall<T>): SessionResult<T> =
            kotlinx.coroutines.withTimeoutOrNull(
                if (call.method.name == "forge.mergeStack") 600_000L else 45_000L
            ) {
                client.call(call, writeOn = connection)
            } ?: Failure("The forge request timed out.", replyLost = true)

        private fun places(quotes: List<QuoteLink>) =
            if (QUOTE_PLACES in connection.features) quotes else emptyList()

        suspend fun send(
            session: String,
            text: String,
            delivery: Delivery? = null,
            attachments: List<Attachment> = emptyList(),
            again: Boolean = false,
            key: String? = null,
            replaces: String? = null,
            replaceThrough: Long? = null,
            quotes: List<QuoteLink> = emptyList(),
            secrets: List<MessageSecret> = emptyList(),
        ): SessionResult<Unit> {
            if (!validMessage(text, attachments.isNotEmpty())) return invalidText
            if (!validAttachments(attachments, attachmentLimits(connection.features)))
                return Failure("Check the message attachments.")
            val ids = attachments.takeIf { it.isNotEmpty() }?.map { it.id }
            if (secrets.isNotEmpty()) {
                if (
                    key == null ||
                        MESSAGE_SECRETS !in connection.features ||
                        delivery != null ||
                        again ||
                        replaces != null
                )
                    return Failure("Temporary secrets require an idle connected session.")
                val reply =
                    client.call(
                        sendWithSecrets(session, text, key, ids, places(quotes), secrets),
                        writeOn = connection,
                    )
                return if (reply is Failure)
                    Failure("Could not send the protected message. Check the session and retry.")
                else reply
            }
            val sending = client.measure(AppOperation.SEND, session)
            return client
                .call(
                    sendMessage(
                        session,
                        text,
                        delivery,
                        ids,
                        again,
                        key,
                        replaces,
                        replaceThrough,
                        places(quotes),
                        quickReply =
                            delivery == Delivery.STEER && QUICK_REPLIES in connection.features,
                    ),
                    writeOn = connection,
                    work = sending,
                )
                .also { if (it is Success) sending?.end() }
        }

        suspend fun editQueued(
            session: String,
            entry: String,
            text: String,
            attachments: List<Attachment>,
            quotes: List<QuoteLink> = emptyList(),
            revision: Long? = null,
        ): SessionResult<Unit> {
            if (!validMessage(text, attachments.isNotEmpty())) return invalidText
            if (!validAttachments(attachments, attachmentLimits(connection.features)))
                return Failure("Check the message attachments.")
            return client.call(
                editQueuedMessage(
                    session,
                    entry,
                    text,
                    attachments.map { it.id },
                    places(quotes),
                    revision,
                ),
                writeOn = connection,
            )
        }

        private fun expectedRevision(revision: Long?) = revision.takeIf {
            QUEUE_ACTION_REVISIONS in connection.features
        }

        suspend fun unqueue(session: String, entry: String, revision: Long? = null) =
            client.call(
                unqueueMessage(session, entry, expectedRevision(revision)),
                writeOn = connection,
            )

        suspend fun moveQueued(session: String, entry: String, before: String?) =
            client.call(moveQueuedMessage(session, entry, before), writeOn = connection)

        suspend fun sendQueued(session: String, entry: String, revision: Long? = null) =
            client.call(
                sendQueuedMessage(
                    session,
                    entry,
                    expectedRevision(revision),
                    quickReply = QUICK_REPLIES in connection.features,
                ),
                writeOn = connection,
            )

        suspend fun restoreQueued(session: String, entry: String) =
            client.call(restoreQueuedMessage(session, entry), writeOn = connection)

        suspend fun identify(name: String?, icon: String?) =
            client.call(updateIdentity(name, icon), writeOn = connection)

        suspend fun checkTitleConnection(
            endpoint: TitleEndpoint,
            key: String?,
            withoutKey: Boolean,
        ) = client.call(checkTitleApi(endpoint, key, withoutKey), writeOn = connection)

        suspend fun changeTitleKey(endpoint: TitleEndpoint, key: String?) =
            client.call(
                if (key == null) removeTitleKey() else setTitleKey(endpoint, key),
                writeOn = connection,
            )

        suspend fun changeSettings(change: SettingsChange) = send(settingsCall(change))

        suspend fun <T> send(call: SessionCall<T>) = client.call(call, writeOn = connection)

        suspend fun rename(session: String, title: String, expected: String? = null) =
            client.call(renameSession(session, title, expected), writeOn = connection)

        suspend fun suggest(session: String, title: String) =
            client.call(suggestName(session, title), writeOn = connection)

        suspend fun pin(session: String, pinned: Boolean, restore: Long? = null) =
            client.call(pinSession(session, pinned, restore), writeOn = connection)

        suspend fun keep(session: String, kept: Boolean) =
            client.call(keepSession(session, kept), writeOn = connection)

        suspend fun archive(session: String, archived: Boolean) =
            client.call(archiveSession(session, archived), writeOn = connection)

        suspend fun snooze(session: String, until: Long?) =
            client.call(snoozeSession(session, until), writeOn = connection)

        suspend fun goOn(session: String, on: Boolean) =
            client.call(goOnAfterLimit(session, on), writeOn = connection)

        suspend fun markRead(session: String, seq: Long? = null) =
            client.call(readMark(session, seq), writeOn = connection)

        suspend fun markUnread(session: String) =
            client.call(unreadMark(session), writeOn = connection)

        suspend fun stop(session: String) = client.call(stopSession(session), writeOn = connection)

        suspend fun stopSubagent(session: String, item: String) =
            client.call(subagentStop(session, item), writeOn = connection)

        suspend fun stopBackground(session: String, id: String) =
            client.call(backgroundStop(session, id), writeOn = connection)

        suspend fun setModel(
            session: String,
            model: String?,
            thinkingLevel: String?,
            fast: Boolean? = null,
            ultracode: Boolean? = null,
            contextTier: String? = null,
            acpOptions: Map<String, String>? = null,
        ) =
            client.call(
                modelChange(
                    session,
                    model,
                    thinkingLevel,
                    fast,
                    ultracode,
                    contextTier.takeIf { COPILOT_OPTIONS in connection.features },
                    acpOptions = acpOptions,
                ),
                writeOn = connection,
            )

        suspend fun switchAgent(session: String, agent: String, giveSummary: Boolean? = null) =
            client.call(agentSwitch(session, agent, giveSummary), writeOn = connection)

        suspend fun restartAgent(session: String) =
            if (RESTART_AGENT in connection.features)
                client.call(agentRestart(session), writeOn = connection)
            else Failure("This server cannot restart the agent.", "unsupported")

        suspend fun addFavorite(favorite: FavoriteModel) =
            client.call(favoriteAdd(favorite), writeOn = connection)

        suspend fun removeFavorite(agent: String, model: String) =
            client.call(favoriteRemove(agent, model), writeOn = connection)

        suspend fun compact(session: String) =
            client.call(compactSession(session), writeOn = connection)

        suspend fun setMode(session: String, mode: PermissionMode) =
            client.call(modeChange(session, mode), writeOn = connection)

        suspend fun setApart(id: String, apart: Boolean) = send(setProjectApart(id, apart))

        suspend fun setTrust(id: String, trust: ProjectTrust) =
            client.call(setProjectTrust(id, trust), writeOn = connection)

        suspend fun removeProject(project: String, sessions: Long) =
            client.call(
                projectRemove(
                    project,
                    sessions.takeIf { PROJECT_REMOVAL_COUNT in connection.features },
                ),
                writeOn = connection,
            )

        suspend fun saveSecret(
            project: String,
            name: String,
            value: String,
            onlyIfAbsent: Boolean = false,
        ) = client.call(setProjectSecret(project, name, value, onlyIfAbsent), writeOn = connection)

        suspend fun secret(
            session: String,
            request: SessionRequest,
            details: RequestDetails,
            value: String?,
        ): SessionResult<Unit> {
            if (
                details !is RequestDetails.Secret ||
                    requests.available(session, request) != details ||
                    value != null && !validSecret(value)
            )
                return Failure("The answer could not be sent.")
            return client.call(
                answerSecret(session, request.id, details, value),
                writeOn = connection,
            )
        }

        suspend fun answer(
            session: String,
            request: SessionRequest,
            answer: Answer,
        ): SessionResult<Unit> {
            val details =
                requests.available(session, request)
                    ?: return Failure("Open this request before answering it.")
            if (
                answer is Answer.Questions &&
                    answer.answers.any { it.attachments.isNotEmpty() } &&
                    ANSWER_ATTACHMENTS !in connection.features
            )
                return Failure("This computer cannot take files with an answer.")
            if (
                answer is Answer.Approval &&
                    answer.choice == "allow-folder" &&
                    FOLDER_APPROVALS !in connection.features
            )
                return Failure("This computer cannot remember approvals for a folder.")
            if (!answer.matches(details)) return Failure("Choose a valid answer for this request.")
            return client.call(
                answerRequest(session, request.id, details, answer),
                writeOn = connection,
            )
        }

        /**
         * Answers an approval that may wait beside an older one. Sends nothing and returns null
         * when it no longer waits as it was [shown].
         */
        suspend fun answerBeside(
            session: String,
            request: SessionRequest,
            shown: RequestDetails.Approval,
            answer: Answer,
        ): SessionResult<Unit>? {
            if (requests.beside(session, request) != shown || !answer.matches(shown)) return null
            return client.call(
                answerRequest(session, request.id, shown, answer),
                writeOn = connection,
            )
        }
    }
}
