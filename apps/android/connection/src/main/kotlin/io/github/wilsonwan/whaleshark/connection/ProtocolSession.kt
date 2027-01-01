package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.protocol.ACP_DOWNLOADS
import io.github.wilsonwan.whaleshark.protocol.ACP_UPDATE_TARGET
import io.github.wilsonwan.whaleshark.protocol.AGENT_BROWSER_ACCESS
import io.github.wilsonwan.whaleshark.protocol.AGENT_DESKTOPS
import io.github.wilsonwan.whaleshark.protocol.AGENT_FIELDS
import io.github.wilsonwan.whaleshark.protocol.AGENT_LAUNCH
import io.github.wilsonwan.whaleshark.protocol.AGENT_UPDATES
import io.github.wilsonwan.whaleshark.protocol.AGENT_UPDATE_CHECKS
import io.github.wilsonwan.whaleshark.protocol.ANSWER_ATTACHMENTS
import io.github.wilsonwan.whaleshark.protocol.ARCHIVE_AFTER_MERGE
import io.github.wilsonwan.whaleshark.protocol.AUTOMATIC_ARCHIVE
import io.github.wilsonwan.whaleshark.protocol.AUTOMATION_NOTICES
import io.github.wilsonwan.whaleshark.protocol.AppRecord
import io.github.wilsonwan.whaleshark.protocol.BACKGROUND_REQUESTS
import io.github.wilsonwan.whaleshark.protocol.BUILDS
import io.github.wilsonwan.whaleshark.protocol.BUILD_FILES
import io.github.wilsonwan.whaleshark.protocol.CANCEL_UPLOAD
import io.github.wilsonwan.whaleshark.protocol.CHANGED_QUICK_REPLIES
import io.github.wilsonwan.whaleshark.protocol.CHANGED_SETTINGS
import io.github.wilsonwan.whaleshark.protocol.CHANGED_VARIABLES
import io.github.wilsonwan.whaleshark.protocol.CHANGE_NOTICES
import io.github.wilsonwan.whaleshark.protocol.CHECKED_SESSION_ACTIONS
import io.github.wilsonwan.whaleshark.protocol.CHECKED_SESSION_LIST_WRITES
import io.github.wilsonwan.whaleshark.protocol.CLI_CONVERSATIONS
import io.github.wilsonwan.whaleshark.protocol.CLONE_DETAILS
import io.github.wilsonwan.whaleshark.protocol.COMMAND_PAGES
import io.github.wilsonwan.whaleshark.protocol.COMPOSER_REFERENCES
import io.github.wilsonwan.whaleshark.protocol.COMPUTER_PROCESSES
import io.github.wilsonwan.whaleshark.protocol.COMPUTER_USE
import io.github.wilsonwan.whaleshark.protocol.CONVERSATION_SEARCH
import io.github.wilsonwan.whaleshark.protocol.COPILOT_OPTIONS
import io.github.wilsonwan.whaleshark.protocol.CUSTOM_ACP
import io.github.wilsonwan.whaleshark.protocol.CUSTOM_LIMITS
import io.github.wilsonwan.whaleshark.protocol.CallException
import io.github.wilsonwan.whaleshark.protocol.CallFailure
import io.github.wilsonwan.whaleshark.protocol.ClientConnection
import io.github.wilsonwan.whaleshark.protocol.ComputerLinks
import io.github.wilsonwan.whaleshark.protocol.Computers
import io.github.wilsonwan.whaleshark.protocol.ConnectionEnd
import io.github.wilsonwan.whaleshark.protocol.ConnectionState
import io.github.wilsonwan.whaleshark.protocol.DELETE_SESSION
import io.github.wilsonwan.whaleshark.protocol.DELETE_SESSION_WORKTREE
import io.github.wilsonwan.whaleshark.protocol.DESKTOP_CONTROL
import io.github.wilsonwan.whaleshark.protocol.DESKTOP_PASTE
import io.github.wilsonwan.whaleshark.protocol.DESKTOP_VIDEO
import io.github.wilsonwan.whaleshark.protocol.DEVICES
import io.github.wilsonwan.whaleshark.protocol.DEVICE_HELPER_SETTINGS
import io.github.wilsonwan.whaleshark.protocol.DEVICE_INPUT
import io.github.wilsonwan.whaleshark.protocol.DEVICE_MAKE
import io.github.wilsonwan.whaleshark.protocol.DEVICE_PAIR
import io.github.wilsonwan.whaleshark.protocol.DEVICE_PAUSE
import io.github.wilsonwan.whaleshark.protocol.DEVICE_PHONES
import io.github.wilsonwan.whaleshark.protocol.DEVICE_START
import io.github.wilsonwan.whaleshark.protocol.DEVICE_TEST_CONTROLS
import io.github.wilsonwan.whaleshark.protocol.DEVICE_TOOLS
import io.github.wilsonwan.whaleshark.protocol.DEVICE_USE
import io.github.wilsonwan.whaleshark.protocol.DIAGNOSTICS_FEATURE
import io.github.wilsonwan.whaleshark.protocol.DirectoryStore
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.FILE_NAMES
import io.github.wilsonwan.whaleshark.protocol.FILE_VIEWS
import io.github.wilsonwan.whaleshark.protocol.FOLDER_AGENTS
import io.github.wilsonwan.whaleshark.protocol.FOLDER_APPROVALS
import io.github.wilsonwan.whaleshark.protocol.FOLDER_ARCHIVE
import io.github.wilsonwan.whaleshark.protocol.FOLDER_COMMANDS
import io.github.wilsonwan.whaleshark.protocol.FOLDER_CUSTOM_ICONS
import io.github.wilsonwan.whaleshark.protocol.FOLDER_ORDER
import io.github.wilsonwan.whaleshark.protocol.FOLDER_PINS
import io.github.wilsonwan.whaleshark.protocol.GITHUB_REPOSITORIES
import io.github.wilsonwan.whaleshark.protocol.GITHUB_REVERT
import io.github.wilsonwan.whaleshark.protocol.GITHUB_SIGN_IN
import io.github.wilsonwan.whaleshark.protocol.GITHUB_STACK_MERGE
import io.github.wilsonwan.whaleshark.protocol.GITHUB_TOOL
import io.github.wilsonwan.whaleshark.protocol.GIT_AUTO_PULL
import io.github.wilsonwan.whaleshark.protocol.GIT_AUTO_STAGE
import io.github.wilsonwan.whaleshark.protocol.GIT_BRANCH_REVIEW
import io.github.wilsonwan.whaleshark.protocol.GIT_COMMITS
import io.github.wilsonwan.whaleshark.protocol.GIT_COMMIT_CHECKOUT
import io.github.wilsonwan.whaleshark.protocol.GIT_COMMIT_INDEX
import io.github.wilsonwan.whaleshark.protocol.GIT_CREATE_BRANCH
import io.github.wilsonwan.whaleshark.protocol.GIT_INIT
import io.github.wilsonwan.whaleshark.protocol.GIT_PUSH_CHECKOUT
import io.github.wilsonwan.whaleshark.protocol.GIT_PUSH_EXPECTED
import io.github.wilsonwan.whaleshark.protocol.GIT_PUSH_HOOKS
import io.github.wilsonwan.whaleshark.protocol.GIT_STATUS_PAGES
import io.github.wilsonwan.whaleshark.protocol.GIT_SWITCH
import io.github.wilsonwan.whaleshark.protocol.GIT_TEXT_RULES
import io.github.wilsonwan.whaleshark.protocol.GIT_TURN_CHANGES
import io.github.wilsonwan.whaleshark.protocol.GOING_BACK
import io.github.wilsonwan.whaleshark.protocol.GO_ON
import io.github.wilsonwan.whaleshark.protocol.GROWN_ITEMS
import io.github.wilsonwan.whaleshark.protocol.GUARDED_EDITS
import io.github.wilsonwan.whaleshark.protocol.GUEST_NOTICES
import io.github.wilsonwan.whaleshark.protocol.Guests
import io.github.wilsonwan.whaleshark.protocol.HELD_MESSAGES
import io.github.wilsonwan.whaleshark.protocol.Hello
import io.github.wilsonwan.whaleshark.protocol.Hub
import io.github.wilsonwan.whaleshark.protocol.HubMcp
import io.github.wilsonwan.whaleshark.protocol.IMAGE_READ
import io.github.wilsonwan.whaleshark.protocol.KEEP_RUNS
import io.github.wilsonwan.whaleshark.protocol.LARGE_ATTACHMENTS
import io.github.wilsonwan.whaleshark.protocol.LINKED_FILE_READ
import io.github.wilsonwan.whaleshark.protocol.ListedComputer
import io.github.wilsonwan.whaleshark.protocol.MANUAL_WAKE
import io.github.wilsonwan.whaleshark.protocol.MAX_WAITING_CALLS
import io.github.wilsonwan.whaleshark.protocol.MCP_AGENT_ADD
import io.github.wilsonwan.whaleshark.protocol.MCP_APPS
import io.github.wilsonwan.whaleshark.protocol.MCP_COMMAND_STARTUP
import io.github.wilsonwan.whaleshark.protocol.MCP_EDITS
import io.github.wilsonwan.whaleshark.protocol.MEDIA
import io.github.wilsonwan.whaleshark.protocol.MESSAGE_KEYS
import io.github.wilsonwan.whaleshark.protocol.MESSAGE_SECRETS
import io.github.wilsonwan.whaleshark.protocol.MISSIONS
import io.github.wilsonwan.whaleshark.protocol.MISSION_EDITS
import io.github.wilsonwan.whaleshark.protocol.MISSION_FOLDER_ASKS
import io.github.wilsonwan.whaleshark.protocol.MISSION_MESSAGES
import io.github.wilsonwan.whaleshark.protocol.MISSION_NAMES
import io.github.wilsonwan.whaleshark.protocol.MISSION_NOTICES
import io.github.wilsonwan.whaleshark.protocol.MISSION_PAUSE
import io.github.wilsonwan.whaleshark.protocol.MISSION_RULE_CHANGES
import io.github.wilsonwan.whaleshark.protocol.MISSION_SUGGESTIONS
import io.github.wilsonwan.whaleshark.protocol.MISSION_THREADS
import io.github.wilsonwan.whaleshark.protocol.MISSION_THREAD_EDITS
import io.github.wilsonwan.whaleshark.protocol.MISSION_THREAD_ITEMS
import io.github.wilsonwan.whaleshark.protocol.MISSION_THREAD_NAMES
import io.github.wilsonwan.whaleshark.protocol.MISSION_USAGE
import io.github.wilsonwan.whaleshark.protocol.MODEL_COMPARISON
import io.github.wilsonwan.whaleshark.protocol.NEW_FOLDER
import io.github.wilsonwan.whaleshark.protocol.NEW_FOLDER_COMMIT
import io.github.wilsonwan.whaleshark.protocol.NO_FOLDER
import io.github.wilsonwan.whaleshark.protocol.OtherServerException
import io.github.wilsonwan.whaleshark.protocol.PORT_FAMILY
import io.github.wilsonwan.whaleshark.protocol.PORT_STREAMS
import io.github.wilsonwan.whaleshark.protocol.PRIVATE_FILES
import io.github.wilsonwan.whaleshark.protocol.PROJECT_CHOICES
import io.github.wilsonwan.whaleshark.protocol.PROJECT_CONVERSATION_SEARCH
import io.github.wilsonwan.whaleshark.protocol.PROJECT_PLACES
import io.github.wilsonwan.whaleshark.protocol.PROJECT_RELOCATION
import io.github.wilsonwan.whaleshark.protocol.PROJECT_REMOVAL_COUNT
import io.github.wilsonwan.whaleshark.protocol.PROOFS
import io.github.wilsonwan.whaleshark.protocol.PULL_PUBLISH_EXPECTED
import io.github.wilsonwan.whaleshark.protocol.PUT_ON_GITHUB
import io.github.wilsonwan.whaleshark.protocol.PageRead
import io.github.wilsonwan.whaleshark.protocol.Phones
import io.github.wilsonwan.whaleshark.protocol.PortStreams
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.protocol.QUESTION_LIMITS
import io.github.wilsonwan.whaleshark.protocol.QUEUED_FILE_REUSE
import io.github.wilsonwan.whaleshark.protocol.QUEUE_ACTIONS
import io.github.wilsonwan.whaleshark.protocol.QUEUE_ACTION_REVISIONS
import io.github.wilsonwan.whaleshark.protocol.QUEUE_EDITS
import io.github.wilsonwan.whaleshark.protocol.QUEUE_REVISIONS
import io.github.wilsonwan.whaleshark.protocol.QUICK_REPLIES
import io.github.wilsonwan.whaleshark.protocol.QUOTE_PLACES
import io.github.wilsonwan.whaleshark.protocol.READ_ALOUD
import io.github.wilsonwan.whaleshark.protocol.REPLACE_SIDE_CHAT
import io.github.wilsonwan.whaleshark.protocol.REPLACE_VARIABLE
import io.github.wilsonwan.whaleshark.protocol.REPOSITORY_DEFAULTS
import io.github.wilsonwan.whaleshark.protocol.RESET_ID
import io.github.wilsonwan.whaleshark.protocol.RESTART_AGENT
import io.github.wilsonwan.whaleshark.protocol.RESTORE_PIN
import io.github.wilsonwan.whaleshark.protocol.SAY_INSTEAD
import io.github.wilsonwan.whaleshark.protocol.SCHEDULES
import io.github.wilsonwan.whaleshark.protocol.SCHEDULE_DELIVERY
import io.github.wilsonwan.whaleshark.protocol.SESSIONS_GO_ON
import io.github.wilsonwan.whaleshark.protocol.SESSION_FOLDER_MOVE
import io.github.wilsonwan.whaleshark.protocol.SESSION_FOLDER_RECOVERY
import io.github.wilsonwan.whaleshark.protocol.SESSION_LINKS
import io.github.wilsonwan.whaleshark.protocol.SESSION_MOVE
import io.github.wilsonwan.whaleshark.protocol.SESSION_MOVE_HISTORY
import io.github.wilsonwan.whaleshark.protocol.SESSION_MOVE_PROPOSALS
import io.github.wilsonwan.whaleshark.protocol.SESSION_MOVE_SETTINGS
import io.github.wilsonwan.whaleshark.protocol.SESSION_PORTS
import io.github.wilsonwan.whaleshark.protocol.SESSION_SEARCH
import io.github.wilsonwan.whaleshark.protocol.SESSION_SERVERS
import io.github.wilsonwan.whaleshark.protocol.SESSION_TITLE_INSTRUCTIONS
import io.github.wilsonwan.whaleshark.protocol.SHARED_PROJECTS
import io.github.wilsonwan.whaleshark.protocol.SIDE_CHATS
import io.github.wilsonwan.whaleshark.protocol.SIDE_CHAT_KEYS
import io.github.wilsonwan.whaleshark.protocol.SIDE_CHAT_LIST
import io.github.wilsonwan.whaleshark.protocol.SKILLS
import io.github.wilsonwan.whaleshark.protocol.SKILL_TEXT
import io.github.wilsonwan.whaleshark.protocol.SPEECH_RECOMMENDATION
import io.github.wilsonwan.whaleshark.protocol.START_ANEW
import io.github.wilsonwan.whaleshark.protocol.SUGGEST_NAME
import io.github.wilsonwan.whaleshark.protocol.SavedSettings
import io.github.wilsonwan.whaleshark.protocol.SessionMethods
import io.github.wilsonwan.whaleshark.protocol.TERMINAL_OPEN_PAGE
import io.github.wilsonwan.whaleshark.protocol.TERMINAL_READ
import io.github.wilsonwan.whaleshark.protocol.TIMELINE_FIND
import io.github.wilsonwan.whaleshark.protocol.TerminalOutput
import io.github.wilsonwan.whaleshark.protocol.USAGE_CHOICE
import io.github.wilsonwan.whaleshark.protocol.USAGE_PRICING
import io.github.wilsonwan.whaleshark.protocol.VisualCheck
import io.github.wilsonwan.whaleshark.protocol.VisualChecks
import io.github.wilsonwan.whaleshark.protocol.WINDOWS_SHELL
import io.github.wilsonwan.whaleshark.protocol.WORKTREE_ARCHIVE_COMMAND
import io.github.wilsonwan.whaleshark.protocol.WORKTREE_CACHE_CLEANUP
import io.github.wilsonwan.whaleshark.protocol.WORKTREE_PREPARATION
import io.github.wilsonwan.whaleshark.protocol.WORKTREE_RESTORE
import io.github.wilsonwan.whaleshark.protocol.WORKTREE_SETUP
import io.github.wilsonwan.whaleshark.protocol.WORKTREE_SETUP_WAIT
import io.github.wilsonwan.whaleshark.protocol.Webhooks
import io.github.wilsonwan.whaleshark.protocol.readPage
import io.github.wilsonwan.whaleshark.protocol.uploadAttachment
import java.io.IOException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject

/** The protocol's limit, less the directory's one subscribe and the one `ping`. */
const val MAX_CALLS = MAX_WAITING_CALLS - 2

private val PING_LIMIT = 10.seconds

internal sealed interface SessionEnd {
    val message: String

    data class Incompatible(val server: Hello, override val message: String) : SessionEnd

    data class PingUnanswered(override val message: String) : SessionEnd

    data class OtherServer(override val message: String) : SessionEnd

    data class Ended(override val message: String, val pairingEnded: Boolean = false) : SessionEnd
}

private fun Duration.seconds() =
    inWholeMilliseconds.toBigDecimal().movePointLeft(3).stripTrailingZeros().toPlainString()

private sealed interface Arrival {
    class Told(val event: Event) : Arrival

    class Printed(val output: TerminalOutput) : Arrival
}

fun phoneFeatures(visuals: VisualDrawing? = null) =
    listOfNotNull(
        "dictation",
        "dictation-engines",
        "dictation-corrections",
        "short-text-writers",
        "dictation-options",
        "checked-word-edits",
        READ_ALOUD,
        "favorites",
        GROWN_ITEMS,
        Phones.FEATURE,
        Phones.SIGN_OUT,
        Phones.NAMES,
        Computers.FEATURE,
        "project-icons",
        GIT_SWITCH,
        GIT_CREATE_BRANCH,
        SESSION_LINKS,
        GIT_TURN_CHANGES,
        GIT_COMMITS,
        GIT_BRANCH_REVIEW,
        GIT_AUTO_STAGE,
        PULL_PUBLISH_EXPECTED,
        "git-stop",
        GIT_INIT,
        GIT_STATUS_PAGES,
        PUT_ON_GITHUB,
        GIT_PUSH_EXPECTED,
        GIT_COMMIT_CHECKOUT,
        GIT_COMMIT_INDEX,
        GIT_PUSH_CHECKOUT,
        GIT_PUSH_HOOKS,
        IMAGE_READ,
        SESSION_PORTS,
        SESSION_SERVERS,
        PORT_STREAMS,
        PORT_FAMILY,
        SCHEDULES,
        AUTOMATION_NOTICES,
        MISSIONS,
        MISSION_EDITS,
        MISSION_THREADS,
        MISSION_USAGE,
        io.github.wilsonwan.whaleshark.protocol.MISSION_MOVES,
        MISSION_THREAD_EDITS,
        MISSION_RULE_CHANGES,
        MISSION_THREAD_ITEMS,
        MISSION_THREAD_NAMES,
        MISSION_NOTICES,
        MISSION_PAUSE,
        io.github.wilsonwan.whaleshark.protocol.MISSION_LIMITS,
        io.github.wilsonwan.whaleshark.protocol.MISSION_KEPT_FILES,
        MISSION_MESSAGES,
        MISSION_SUGGESTIONS,
        MISSION_NAMES,
        MISSION_FOLDER_ASKS,
        MCP_EDITS,
        MCP_COMMAND_STARTUP,
        MCP_AGENT_ADD,
        START_ANEW,
        RESTART_AGENT,
        COMPUTER_USE,
        COMPUTER_PROCESSES,
        AGENT_LAUNCH,
        CHANGED_VARIABLES,
        REPLACE_VARIABLE,
        AGENT_UPDATES,
        "acp-offers",
        AGENT_UPDATE_CHECKS,
        CUSTOM_ACP,
        ACP_DOWNLOADS,
        "acp-details",
        ACP_UPDATE_TARGET,
        ARCHIVE_AFTER_MERGE,
        AUTOMATIC_ARCHIVE,
        RESET_ID,
        CLI_CONVERSATIONS,
        Guests.FEATURE,
        GUEST_NOTICES,
        Guests.LOANS,
        Webhooks.FEATURE,
        Webhooks.DELIVERIES,
        CHANGE_NOTICES,
        CONVERSATION_SEARCH,
        PROJECT_CONVERSATION_SEARCH,
        SESSION_SEARCH,
        TIMELINE_FIND,
        SPEECH_RECOMMENDATION,
        FOLDER_APPROVALS,
        ANSWER_ATTACHMENTS,
        QUESTION_LIMITS,
        SAY_INSTEAD,
        "subagent-steps",
        BACKGROUND_REQUESTS,
        COMPOSER_REFERENCES,
        SIDE_CHATS,
        SIDE_CHAT_LIST,
        QUICK_REPLIES,
        REPLACE_SIDE_CHAT,
        SIDE_CHAT_KEYS,
        FILE_NAMES,
        LINKED_FILE_READ,
        FILE_VIEWS,
        MEDIA,
        GO_ON,
        SESSIONS_GO_ON,
        GOING_BACK,
        GUARDED_EDITS,
        QUOTE_PLACES,
        KEEP_RUNS,
        CHECKED_SESSION_ACTIONS,
        RESTORE_PIN,
        MANUAL_WAKE,
        CHECKED_SESSION_LIST_WRITES,
        SUGGEST_NAME,
        DELETE_SESSION,
        SESSION_MOVE,
        SESSION_MOVE_HISTORY,
        SESSION_MOVE_PROPOSALS,
        SESSION_MOVE_SETTINGS,
        PRIVATE_FILES,
        DELETE_SESSION_WORKTREE,
        AGENT_FIELDS,
        CHANGED_SETTINGS,
        CHANGED_QUICK_REPLIES,
        USAGE_CHOICE,
        CUSTOM_LIMITS,
        USAGE_PRICING,
        SCHEDULE_DELIVERY,
        GIT_TEXT_RULES,
        GIT_AUTO_PULL,
        SESSION_TITLE_INSTRUCTIONS,
        "pi-extension-ui",
        "pi-fast",
        WINDOWS_SHELL,
        AGENT_BROWSER_ACCESS,
        GITHUB_SIGN_IN,
        GITHUB_TOOL,
        "forge-confirmation",
        "forge-issue-version",
        GITHUB_REVERT,
        GITHUB_STACK_MERGE,
        NEW_FOLDER,
        NEW_FOLDER_COMMIT,
        "review-requests",
        "pull-chains",
        "forge-check-run",
        "forge-since-look",
        "forge-comment-kind",
        "forge-start-remote",
        NO_FOLDER,
        GITHUB_REPOSITORIES,
        CLONE_DETAILS,
        "github-run-approval",
        SHARED_PROJECTS,
        PROJECT_PLACES,
        PROJECT_RELOCATION,
        SESSION_FOLDER_RECOVERY,
        SESSION_FOLDER_MOVE,
        PROJECT_CHOICES,
        FOLDER_AGENTS,
        FOLDER_CUSTOM_ICONS,
        PROJECT_REMOVAL_COUNT,
        FOLDER_COMMANDS,
        REPOSITORY_DEFAULTS,
        COMMAND_PAGES,
        WORKTREE_RESTORE,
        COPILOT_OPTIONS,
        WORKTREE_CACHE_CLEANUP,
        WORKTREE_PREPARATION,
        WORKTREE_SETUP,
        WORKTREE_SETUP_WAIT,
        WORKTREE_ARCHIVE_COMMAND,
        FOLDER_PINS,
        FOLDER_ORDER,
        FOLDER_ARCHIVE,
        SavedSettings.FEATURE,
        SavedSettings.SESSION_PIN_ORDER,
        SavedSettings.KEPT_FILTERS,
        Hub.FEATURE,
        HubMcp.FEATURE,
        HubMcp.MOVES,
        Hub.DEVICES,
        Hub.REACH,
        ComputerLinks.FEATURE,
        AppRecord.FEATURE,
        DIAGNOSTICS_FEATURE,
        QUEUE_EDITS,
        QUEUE_REVISIONS,
        QUEUE_ACTION_REVISIONS,
        HELD_MESSAGES,
        QUEUED_FILE_REUSE,
        TERMINAL_READ,
        TERMINAL_OPEN_PAGE,
        QUEUE_ACTIONS,
        DEVICES,
        DEVICE_TEST_CONTROLS,
        DEVICE_HELPER_SETTINGS,
        DEVICE_INPUT,
        DEVICE_PAUSE,
        DEVICE_USE,
        AGENT_DESKTOPS,
        DESKTOP_CONTROL,
        DESKTOP_PASTE,
        DESKTOP_VIDEO,
        BUILDS,
        BUILD_FILES,
        PROOFS,
        DEVICE_START,
        DEVICE_MAKE,
        DEVICE_PHONES,
        DEVICE_PAIR,
        DEVICE_TOOLS,
        CANCEL_UPLOAD,
        MODEL_COMPARISON,
        MESSAGE_KEYS,
        LARGE_ATTACHMENTS,
        MESSAGE_SECRETS,
        SKILLS,
        SKILL_TEXT,
        visuals?.let { VisualChecks.FEATURE },
        MCP_APPS.takeIf { visuals?.supportsMcpApps == true },
    )

internal class ProtocolSession(
    private val carrier: AttachCarrier,
    private val name: () -> String,
    appVersion: String,
    lastTransfer: Long = 0,
    visuals: VisualDrawing? = null,
    features: List<String> = phoneFeatures(visuals),
) {
    val ports = PortStreams(carrier::write) { carrier.writeFrame(it, null) }
    private val client = ClientConnection(carrier::write, appVersion, features, ports)
    private val checking = visuals?.let { VisualChecking(client, it, ::readPage) }
    private val closedBecause = CompletableDeferred<SessionEnd>()
    private val checks = Channel<Duration>(Channel.CONFLATED)
    private val undelivered = ArrayDeque<Arrival>()
    private val delivery = Mutex()
    private val freeCalls = Semaphore(MAX_CALLS)
    private val transfers = AtomicLong(lastTransfer)

    init {
        client.addEventMessageListener { undelivered.add(Arrival.Told(it)) }
        client.addOutputListener { undelivered.add(Arrival.Printed(it)) }
    }

    val isOpen: Boolean
        get() = client.state.value is ConnectionState.Open && !carrier.hasEnded

    /**
     * Without a [directory] the server sends nothing that was not asked for. [greeted] is called
     * after the server's hello. The session ends when it is not the server [expected] by its id.
     */
    suspend fun start(
        directory: DirectoryStore?,
        expected: String? = null,
        greeted: () -> Unit = {},
    ): ConnectionState.Open? {
        directory?.follow(client)
        client.open()
        val open =
            client.state.first { it != ConnectionState.AwaitingHello } as? ConnectionState.Open
                ?: return null
        greeted()
        if (directory != null) subscribe(directory, expected)
        else if (expected != null && describe()?.id != expected) end(otherServer())
        return open.takeIf { client.state.value is ConnectionState.Open }
    }

    private suspend fun subscribe(directory: DirectoryStore, expected: String?) {
        try {
            directory.subscribe(expected = expected)
        } catch (_: CallException) {
            end(ended("The server on ${name()} did not send its directory."))
        } catch (_: OtherServerException) {
            end(otherServer())
        }
    }

    private fun otherServer() =
        SessionEnd.OtherServer(cutMessage("Another server answered than the one on ${name()}."))

    /** What the server says about its computer now. An event tells each later change. */
    suspend fun describe(): ListedComputer? =
        Computers.subscribe().let { call ->
            try {
                call.method.result(client.call(call.method.name, call.params)).computer
            } catch (_: CallException) {
                null
            }
        }

    suspend fun read(
        events: MutableSharedFlow<Event>,
        output: MutableSharedFlow<TerminalOutput> = MutableSharedFlow(),
    ) {
        while (true) {
            delivery.withLock {
                client.receive(carrier.incoming.receiveCatching().getOrNull() ?: return)
            }
            while (undelivered.isNotEmpty()) when (val arrival = undelivered.removeFirst()) {
                is Arrival.Told -> events.emit(arrival.event)
                is Arrival.Printed -> output.emit(arrival.output)
            }
        }
    }

    suspend fun watchCarrier() {
        val end = carrier.awaitEnd()
        delivery.withLock { end(ended(end.message)) }
    }

    /** A server that does not take the name is no reason to end the connection. */
    suspend fun introduce(phone: String, publicKey: ByteArray?) {
        val call = Phones.introduce(phone, publicKey)
        try {
            client.call(call.method.name, call.params)
        } catch (_: CallException) {}
    }

    fun check(limit: Duration = PING_LIMIT) {
        checks.trySend(limit)
    }

    suspend fun answerChecks() {
        for (limit in checks) {
            if (!answers(limit))
                end(
                    SessionEnd.PingUnanswered(
                        cutMessage("${name()} did not answer within ${limit.seconds()} seconds.")
                    )
                )
        }
    }

    /** False when a `ping` got no reply in time. A connection that ended counts as answered. */
    suspend fun answers(limit: Duration = PING_LIMIT) = withTimeoutOrNull(limit) { ping() } != null

    suspend fun answerVisualChecks() {
        checking?.answer()
    }

    private suspend fun readPage(wanted: VisualCheck): PageRead {
        val asked = readPage(wanted.session, wanted.page)
        return asked.method.result(call(asked.method.name, asked.params))
    }

    private suspend fun ping() {
        try {
            client.ping()
        } catch (e: CallException) {
            if (e.failure == CallFailure.TooManyWaiting) awaitCancellation()
        }
    }

    suspend fun call(method: String, params: JsonObject) = withCall {
        if (method == SessionMethods.dictationAudio.name)
            coroutineScope {
                client.call(method, params) { carrier.writeRequest(it, coroutineContext.job) }
            }
        else client.call(method, params)
    }

    fun sendData(transfer: Long, data: ByteArray) = client.sendData(transfer, data)

    suspend fun upload(upload: Upload) = withCall {
        val transfer = transfers.incrementAndGet()
        if (transfer > ProtocolLimits.MAX_UPLOAD_TRANSFER)
            throw CallException(CallFailure.TooManyWaiting)
        val call =
            uploadAttachment(
                upload.name,
                upload.size,
                transfer.toInt(),
                asFile = upload.asFile,
            )
        coroutineScope {
            val ended =
                launch(start = CoroutineStart.UNDISPATCHED) {
                    client.state.filterIsInstance<ConnectionState.Ended>().first()
                    throw ConnectionEndedException(awaitEnd().message)
                }
            try {
                val reply = upload.withSource { source ->
                    val lastStarted = AtomicBoolean(upload.size == 0L)
                    val result =
                        async(Dispatchers.Unconfined, start = CoroutineStart.UNDISPATCHED) {
                            val received =
                                client.call(call.method.name, call.params) {
                                    carrier.writeRequest(it, coroutineContext.job)
                                }
                            if (!lastStarted.get()) throw IOException()
                            received
                        }
                    try {
                        upload.stream(source, transfer.toInt()) { frame, last ->
                            val started = if (last) ({ lastStarted.set(true) }) else null
                            carrier.writeFrame(frame, started)
                        }
                    } finally {
                        if (!lastStarted.get()) client.cancelUpload(transfer.toInt())
                    }
                    result
                }
                reply.await()
            } finally {
                ended.cancel()
            }
        }
    }

    private suspend inline fun withCall(block: () -> JsonObject): JsonObject {
        if (!freeCalls.tryAcquire()) throw CallException(CallFailure.TooManyWaiting)
        try {
            return block()
        } catch (e: CallException) {
            if (!e.sent && e.failure is CallFailure.Ended) throw NotConnectedException()
            throw if (e.failure is CallFailure.Ended) ConnectionEndedException(awaitEnd().message)
            else e
        } finally {
            freeCalls.release()
        }
    }

    fun end(cause: SessionEnd) {
        closedBecause.complete(cause)
        client.close()
    }

    suspend fun awaitEnd(): SessionEnd =
        when (val end = client.state.filterIsInstance<ConnectionState.Ended>().first().end) {
            is ConnectionEnd.Incompatible ->
                SessionEnd.Incompatible(
                    end.serverHello,
                    cutMessage("The server on ${name()} speaks another version of the protocol."),
                )
            is ConnectionEnd.Bye ->
                ended(end.message.ifBlank { "The server on ${name()} ended the connection." })
                    .copy(pairingEnded = end.reason == Phones.PAIRING_ENDED)
            is ConnectionEnd.ProtocolError ->
                ended("This app could not read the server on ${name()}: ${end.problem}.")
            ConnectionEnd.NoPreamble ->
                ended("${name()} did not answer with the Whaleshark protocol.")
            ConnectionEnd.Closed -> closedBecause.await()
        }

    private fun ended(message: String) = SessionEnd.Ended(cutMessage(serverText(message)))
}
