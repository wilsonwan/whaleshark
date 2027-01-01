package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

data class Cursor(val epoch: String, val seq: Long)

data class EntityKey(val kind: String, val id: String)

/** [seq] is the `seq` of the entity's last change. */
data class Entity(val id: String, val seq: Long, val data: EntityData) {
    val key: EntityKey
        get() = EntityKey(data.kind, id)
}

sealed interface EntityData {
    val kind: String

    /**
     * [name] is the display name when one is set, and otherwise the host name. [hostName] and
     * [icon] are null when an older server sends none; [icon] is empty while none is chosen. Icons
     * are open strings. [serverId] is the server's id for life, and null when an older one sends
     * none.
     */
    data class Machine(
        val name: String,
        val archivedSessions: Long? = null,
        val hostName: String? = null,
        val icon: String? = null,
        val detectedIcon: String? = null,
        /** What was in the way when the server last tried to keep its computer awake. */
        val awakeProblem: String? = null,
        val serverId: String? = null,
        val deletedSession: String? = null,
    ) : EntityData {
        override val kind: String
            get() = "machine"
    }

    /**
     * [trust] is null when an older server sends none. [variables] are the names of the project's
     * environment variables, plain and secret, in the server's order. [sharedKey] is the same for
     * one project on every computer. It is null for a project that stays alone, and when an older
     * server sends none. [address] is where its repository is, without a secret. [apart] tells that
     * the person keeps it apart from others with the same key. [startAgent], [startMode], which is
     * an open string, and [icon] are null while the project follows its computer. [icon] is the
     * path of a picture in the project, or [LETTER_ICON].
     */
    data class Project(
        val name: String,
        val path: String,
        val trust: ProjectTrust?,
        val env: List<EnvironmentVariable> = emptyList(),
        val sharedKey: String? = null,
        val address: String? = null,
        val apart: Boolean = false,
        val withoutFolder: Boolean = false,
        val startAgent: NewSessionAgent? = null,
        val startMode: String? = null,
        val icon: String? = null,
        val folderMark: FolderMark? = null,
        val commands: List<FolderCommand>? = null,
        val repositoryDefaults: RepositoryDefaults? = null,
        val gitText: ProjectGitText? = null,
        val gitAutoPull: Boolean? = null,
        val gitAutoPullStatus: GitAutoPullStatus? = null,
        val agentBrowserAccess: Boolean? = null,
        val titleInstructions: String? = null,
        val archived: Boolean = false,
        val folderMissing: Boolean? = null,
        val secretVariables: List<String> = emptyList(),
        val agentOverrides: Map<String, Boolean> = emptyMap(),
    ) : EntityData {
        val variables: List<String>
            get() = env.map { it.name }

        override val kind: String
            get() = "project"
    }

    /**
     * A project the server removed, with every session in it. A [DirectoryStore] drops both and
     * never holds this.
     */
    data object RemovedProject : EntityData {
        override val kind: String
            get() = "project"
    }

    /**
     * [created] and [lastActivity] are in milliseconds since the epoch. [mode] is an open string.
     * [suggestion] is the prompt the agent predicts the user sends next, sent only while the
     * session is idle. [pullRequest] is the main one of the linked pull requests. [links] is null
     * when nothing is linked and when an older server sends none. [line] is null when an older
     * server sends none. [parent] is the session whose agent started this one, if any.
     * [workingSince] is when the turn started, moved on by the time it waited for answers. It is
     * null while no turn works and when an older server sends none. [background] is what the agent
     * runs beside the conversation, with the few that ended last. It is null when there is nothing
     * and when an older server sends none. [schedule] is the automation whose run started it, also
     * when that was deleted, and [kept] says that the person put it among their own sessions.
     * [mission] is the one it belongs to.
     */
    data class Session(
        val project: String,
        val agent: String,
        val title: String,
        val state: SessionState,
        val created: Long,
        val lastActivity: Long,
        val request: SessionRequest?,
        val mode: String?,
        val queue: SessionQueue?,
        val hold: SessionHold? = null,
        val model: String? = null,
        val thinkingLevel: String? = null,
        val context: SessionContext? = null,
        val unread: Boolean = false,
        val pinnedAt: Long? = null,
        val snoozedUntil: Long? = null,
        val archivedAt: Long? = null,
        val pullRequest: SessionPull? = null,
        val links: LinkSummary? = null,
        val search: SessionSearch? = null,
        val fast: Boolean = false,
        val ultracode: Boolean = false,
        val contextTier: String? = null,
        val copilotAgent: String? = null,
        val worktree: WorktreeState? = null,
        val suggestion: String? = null,
        val line: SessionLine? = null,
        val parent: String? = null,
        val workingSince: Long? = null,
        val startedBy: String? = null,
        val schedule: String? = null,
        val kept: Boolean = false,
        val mission: SessionMission? = null,
        val background: List<SessionBackground>? = null,
        /** Null unless a usage limit stopped the session's last turn. */
        val limitAction: LimitAction? = null,
        val wentBack: WentBack? = null,
        val move: SessionMove? = null,
        val comparison: ModelComparison? = null,
        val moveProposal: MoveProposal? = null,
        /** The steps that its agent wants to do, in their order. */
        val plan: List<PlanStep> = emptyList(),
        /** When its snooze last ended by the clock. Null otherwise, and from older servers. */
        val wokeAt: Long? = null,
        val hasRunningSubagents: Boolean = false,
        val unconfirmedCommands: Boolean = false,
        val worktreeCleaned: Boolean = false,
        val piStatus: List<String>? = null,
        val neverAutoArchive: Boolean = false,
    ) : EntityData {
        override val kind: String
            get() = "session"

        /** Its snooze ended and it was not opened since. */
        val back
            get() = unread && wokeAt != null && wokeAt >= lastActivity

        /** What the order by activity goes by: the end of a snooze counts too. */
        val movedAt
            get() = maxOf(lastActivity, wokeAt ?: 0L)

        /** What the agent runs in the background and did not end. */
        val runningBackground
            get() = background.orEmpty().filter { it.end == null }

        /** Whether a restart of the server cuts a turn or background work off. */
        val losesWorkOnRestart
            get() =
                state == SessionState.WORKING ||
                    state == SessionState.NEEDS_YOU ||
                    runningBackground.isNotEmpty()
    }

    data class Webhooks(val revision: Long) : EntityData {
        override val kind = "webhooks"
    }

    /** The starred models, in the order they were starred. */
    data class Favorites(val models: List<FavoriteModel>) : EntityData {
        override val kind: String
            get() = "favorites"
    }

    /**
     * [defaultPermissionMode] is an open string. [displayName] is null or empty while the machine
     * goes by its host name. Every other nullable value is null when an older server sends none,
     * apart from [newSessionAgent], which is also null while none is set, and [worktreeFolder] and
     * [projectsFolder], which are also null for the default folder.
     */
    data class Settings(
        val defaultPermissionMode: String,
        val defaultProjectTrust: ProjectTrust,
        val displayName: String? = null,
        val knowsNewSessionAgent: Boolean = false,
        val newSessionAgent: NewSessionAgent? = null,
        val titleWriter: TitleWriter? = null,
        val gitTextWriter: ShortWriter? = null,
        val dictationWriter: ShortWriter? = null,
        val titleApi: TitleApi? = null,
        val titleKeySet: Boolean? = null,
        val worktreeFolder: String? = null,
        val projectsFolder: String? = null,
        val branchPrefix: String? = null,
        val branchNaming: BranchNaming? = null,
        val branchInstructions: String? = null,
        val gitTextStyle: GitTextStyle? = null,
        /** Followed only while [gitTextStyle] is [GitTextStyle.CUSTOM]. */
        val gitTextRules: String? = null,
        val pullRequestTemplate: Boolean? = null,
        val dropAgentCredit: Boolean? = null,
        val gitAutoPull: Boolean? = null,
        val continueAfterLimit: Boolean? = null,
        val archiveAfterMerge: String? = null,
        val archiveInactive: Boolean? = null,
        val archiveIdleDays: Int? = null,
        val archiveKeepPullRequests: Boolean? = null,
        val archiveOnClose: Boolean? = null,
        val snoozeUntilLimit: Boolean? = null,
        val promptSuggestions: Boolean? = null,
        val keepAwake: Boolean? = null,
        val keepRecord: Boolean? = null,
        val prepareWorktrees: Boolean? = null,
        val worktreeSweep: Boolean? = null,
        /** Null for a server that apps never update by themselves. */
        val updateByItself: Boolean? = null,
        val updateAgents: Boolean? = null,
        val checkAgentUpdates: Boolean? = null,
        val worktreeIdleDays: Int? = null,
        val windowsShell: WindowsShell? = null,
        val windowsShells: WindowsShells? = null,
        /** Null for a server that forwards no ports. */
        val allowPortForwardStreams: Boolean? = null,
        val discoverSessionPorts: Boolean? = null,
        val agentPreferences: Map<String, AgentPreference>? = null,
        /**
         * The settings with a value for this computer only, among those that follow the person.
         * Null for an older server, whose settings all stay with it.
         */
        val onlyHere: Set<FollowedSetting>? = null,
        val quickReplies: Map<String, Boolean>? = null,
        /**
         * Whether usage outside Whaleshark may be read, by agent. One that is not in it was not
         * answered. Null for an older server.
         */
        val usageSources: Map<String, Boolean>? = null,
        val priceOverrides: List<PriceRow>? = null,
        val modelAliases: List<ModelAlias>? = null,
        /** What the person chose for agents by their ids. Null for an older server. */
        val agentDetails: Map<String, AgentDetail>? = null,
        val agentBrowserAccess: Boolean? = null,
        val titleInstructions: String? = null,
    ) : EntityData {
        override val kind: String
            get() = "settings"
    }

    /**
     * An automation. Its times are in milliseconds since the epoch, and [nextDueAt] is null while
     * no run is planned.
     */
    data class Schedule(
        val enabled: Boolean,
        val nextDueAt: Long?,
        val updatedAt: Long,
        val lastRun: LastRun?,
    ) : EntityData {
        override val kind: String
            get() = "schedule"
    }

    /** An automation the server removed. A [DirectoryStore] drops it and never holds this. */
    data object RemovedSchedule : EntityData {
        override val kind: String
            get() = "schedule"
    }

    /**
     * A stream of work with a coordinator, in short. [Missions.get] reads it whole, and a new
     * [updatedAt] says that it changed. Times are in milliseconds since the epoch.
     */
    data class Mission(
        val title: String,
        /** An emoji, or empty. */
        val icon: String,
        val reached: Boolean,
        /** The session of the coordinator. */
        val session: String?,
        val done: Long,
        val total: Long,
        /** The waiting count excludes open asks about deleted conversations. */
        val needsYou: Long,
        val newDecisions: Long,
        val createdAt: Long,
        val updatedAt: Long,
        val archivedAt: Long?,
        /**
         * One of [MissionNotices], or a word of a later server. Null from a server without
         * [MISSION_NOTICES].
         */
        val notify: String? = null,
        val color: MissionColor? = null,
        /** Since when it is paused, or null, also from an older server. */
        val pausedAt: Long? = null,
        /**
         * The sessions whose work a pause ended and that did nothing since: the coordinator first,
         * then in the order of the plan. A change of it leaves [updatedAt] as it is.
         */
        val cutOff: List<String> = emptyList(),
        /**
         * How much news waits that the coordinator will not be told by itself. A change of it
         * leaves [updatedAt] as it is.
         */
        val newsWaiting: Long = 0,
        /** Null from a server without [MISSION_LIBRARY]. */
        val library: MissionLibraryState? = null,
        /**
         * When the coordinator last gave a sign, while the server takes it for silent. Null in
         * every other case, also from an older server. A change of it leaves [updatedAt] as it is.
         */
        val silentSince: Long? = null,
        /** Whether [Missions.get] has open asks. Older servers leave this out. */
        val hasAsks: Boolean = false,
    ) : EntityData {
        override val kind: String
            get() = "mission"
    }

    /**
     * A part of a mission together with its session, which [session] names once it has started. The
     * id is that of the part. All times are in milliseconds since the epoch.
     */
    data class MissionThread(
        val mission: String,
        val title: String,
        val state: MissionThreadState,
        /** Since when it is in this [state]. */
        val since: Long,
        val session: String?,
        /** Before it has started, why it could not start or else what it is about. */
        val about: String,
        /** Who made it: `coordinator`, `person`, `moved`, `schedule` or a later word. */
        val origin: String,
        /** Set while its part is done, whatever the [state] is. */
        val resolvedAt: Long?,
        /** `person`, `coordinator`, `quiet` or a later word. */
        val resolvedBy: String?,
        val createdAt: Long,
        /** Null once it has started, and for one that was turned down or never suggested. */
        val suggestion: ThreadSuggestion? = null,
        /** Set while it runs, or ran last, on another computer. [session] is null then. */
        val on: ThreadElsewhere? = null,
    ) : EntityData {
        override val kind: String
            get() = "mission-thread"
    }

    /** A thread the server took out. A [DirectoryStore] drops it and never holds this. */
    data object RemovedMissionThread : EntityData {
        override val kind: String
            get() = "mission-thread"
    }

    /** The machine's MCP servers, in the server's order. */
    data class Mcp(val servers: List<McpServer>, val switches: List<McpSwitch> = emptyList()) :
        EntityData {
        override val kind: String
            get() = "mcp"
    }
}

/** A value this version does not know is read as [ASK]. */
enum class ProjectTrust(val wire: String) {
    ASK("ask"),
    TRUSTED("trusted"),
    UNTRUSTED("untrusted"),
}

/** A state this version does not know is read as [IDLE]. */
enum class SessionState(val wire: String) {
    IDLE("idle"),
    WORKING("working"),
    NEEDS_YOU("needs-you"),
    DONE("done"),
    STOPPED("stopped"),
    ERROR("error"),
}

/** [kind] is an open set. [at] is in milliseconds since the epoch; [seq] is its timeline item's. */
data class SessionRequest(val id: String, val kind: String, val at: Long, val seq: Long)

enum class SessionLineKind(val wire: String) {
    REQUEST("request"),
    STEP("step"),
    ANSWER("answer"),
}

/**
 * One sentence about what goes on in a session. [files] is set when it speaks for several requests
 * that each only read, or only edit, files: how many files they are about together.
 */
data class SessionLine(val kind: SessionLineKind, val text: String, val files: Long? = null)

enum class StepState(internal val wire: String) {
    TODO("todo"),
    DOING("doing"),
    DONE("done"),
}

private const val MAX_PLAN_STEPS = 30

data class PlanStep(val text: String, val state: StepState)

/** What the server does with a session when its usage limit ends. */
enum class LimitAction {
    CONTINUE,
    SNOOZE,
    NONE,
}

data class SessionContext(val used: Long, val limit: Long)

data class SessionHold(val reason: String, val until: Long)

data class SessionQueue(val count: Long, val version: Long)

/** [entities] holds only kinds this version knows. */
data class DirectorySubscribeResult(
    val epoch: String,
    val seq: Long,
    val reset: Boolean,
    val entities: List<Entity>,
)

/** [entities] holds only kinds this version knows. [seq] is above [previous]. */
data class DirectoryChange(
    val epoch: String,
    val previous: Long,
    val seq: Long,
    val entities: List<Entity>,
)

private const val MAX_PROMPT_SUGGESTION_LENGTH = 2000
internal const val MAX_SESSION_LINE_LENGTH = 160

internal val serverId = Regex("[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
internal val randomId = Regex("[A-Za-z0-9_-]{22}")
internal val agentId = Regex("[a-z][a-z0-9]*")
internal val requestId = Regex("[A-Za-z0-9-]{1,${ProtocolLimits.MAX_REQUEST_ID_LENGTH}}")

internal fun readBounded(value: JsonElement, path: String, max: Int): String {
    val text = readString(value, path)
    if (text.length > max) invalid(path, "expected at most $max characters")
    return text
}

private val entityDataReaders: Map<String, (Fields) -> EntityData> =
    mapOf(
        "machine" to
            { data ->
                EntityData.Machine(
                    data.text("name", ProtocolLimits.MAX_MACHINE_NAME_LENGTH),
                    data.optional("archivedSessions", ::readCount),
                    data.optional("hostName") { value, path ->
                        readText(value, path, ProtocolLimits.MAX_MACHINE_NAME_LENGTH)
                    },
                    data.optional("icon") { value, path ->
                        readBounded(value, path, ProtocolLimits.MAX_MACHINE_ICON_LENGTH)
                    },
                    data.optional("detectedIcon") { value, path ->
                        readText(value, path, ProtocolLimits.MAX_MACHINE_ICON_LENGTH)
                    },
                    data.optional("awakeProblem") { value, path ->
                        readText(value, path, ProtocolLimits.MAX_AWAKE_PROBLEM_LENGTH)
                    },
                    data.optional("serverId") { value, path ->
                        readString(value, path).also {
                            if (!serverId.matches(it)) invalid(path, "expected a lowercase UUID")
                        }
                    },
                    data.optional("deletedSession", ::readString),
                )
            },
        "project" to
            { data ->
                if ("removed" in data.json && data.boolean("removed")) EntityData.RemovedProject
                else readProject(data)
            },
        "favorites" to { data -> EntityData.Favorites(data.list("models", read = ::readFavorite)) },
        "session" to ::readSession,
        "schedule" to ::readScheduleData,
        "webhooks" to { EntityData.Webhooks(it.count("revision")) },
        "mission" to ::readMissionData,
        "mission-thread" to
            { data ->
                if ("removed" in data.json && data.boolean("removed"))
                    EntityData.RemovedMissionThread
                else readMissionThread(data)
            },
        "settings" to
            { data ->
                EntityData.Settings(
                    defaultPermissionMode =
                        data.text("defaultPermissionMode", ProtocolLimits.MAX_MODE_ID_LENGTH),
                    defaultProjectTrust =
                        readProjectTrust(
                            data.required("defaultProjectTrust"),
                            data.at("defaultProjectTrust"),
                        ),
                    displayName =
                        data.optional("displayName") { value, path ->
                            readBounded(value, path, ProtocolLimits.MAX_MACHINE_NAME_LENGTH)
                        },
                    titleWriter = data.optional("titleWriter", ::readTitleWriter),
                    gitTextWriter = data.nullable("gitTextWriter", ::readShortWriter),
                    dictationWriter = data.nullable("dictationWriter", ::readShortWriter),
                    agentBrowserAccess = data.optional("agentBrowserAccess", ::readBoolean),
                    titleInstructions = data.optional("titleInstructions", ::readTitleInstructions),
                    titleApi = data.nullable("titleApi", ::readTitleApi),
                    titleKeySet = data.optional("titleKeySet", ::readBoolean),
                    knowsNewSessionAgent = "newSessionAgent" in data.json,
                    newSessionAgent = data.nullable("newSessionAgent", ::readNewSessionAgent),
                    worktreeFolder =
                        data.nullable("worktreeFolder") { value, path ->
                            readText(value, path, ProtocolLimits.MAX_PATH_LENGTH)
                        },
                    projectsFolder =
                        data.nullable("projectsFolder") { value, path ->
                            readText(value, path, ProtocolLimits.MAX_PATH_LENGTH)
                        },
                    branchPrefix =
                        data.optional("branchPrefix") { value, path ->
                            readBounded(value, path, ProtocolLimits.MAX_PATH_LENGTH)
                        },
                    branchNaming = data.optional("branchNaming", ::readBranchNaming),
                    branchInstructions =
                        data.optional("branchInstructions") { value, path ->
                            readBounded(value, path, ProtocolLimits.MAX_PATH_LENGTH)
                        },
                    gitTextStyle = data.optional("gitTextStyle", ::readGitTextStyle),
                    gitTextRules = data.optional("gitTextRules", ::readGitTextRules),
                    pullRequestTemplate = data.optional("pullRequestTemplate", ::readBoolean),
                    dropAgentCredit = data.optional("dropAgentCredit", ::readBoolean),
                    gitAutoPull = data.optional("gitAutoPull", ::readBoolean),
                    continueAfterLimit = data.optional("continueAfterLimit", ::readBoolean),
                    archiveAfterMerge = data.optional("archiveAfterMerge", ::readString),
                    archiveInactive = data.optional("archiveInactive", ::readBoolean),
                    archiveIdleDays =
                        data.optional("archiveIdleDays") { value, path ->
                            val days = readCount(value, path)
                            if (days !in 1..365) invalid(path, "expected 1 to 365 days")
                            days.toInt()
                        },
                    archiveKeepPullRequests =
                        data.optional("archiveKeepPullRequests", ::readBoolean),
                    archiveOnClose = data.optional("archiveOnClose", ::readBoolean),
                    snoozeUntilLimit = data.optional("snoozeUntilLimit", ::readBoolean),
                    promptSuggestions = data.optional("promptSuggestions", ::readBoolean),
                    keepAwake = data.optional("keepAwake", ::readBoolean),
                    keepRecord = data.optional("keepRecord", ::readBoolean),
                    prepareWorktrees = data.optional("prepareWorktrees", ::readBoolean),
                    worktreeSweep = data.optional("worktreeSweep", ::readBoolean),
                    updateByItself = data.optional("updateByItself", ::readBoolean),
                    updateAgents = data.optional("updateAgents", ::readBoolean),
                    windowsShell = data.optional("windowsShell", ::readWindowsShell),
                    windowsShells = data.optional("windowsShells", ::readWindowsShells),
                    checkAgentUpdates = data.optional("checkAgentUpdates", ::readBoolean),
                    allowPortForwardStreams =
                        data.optional("allowPortForwardStreams", ::readBoolean),
                    discoverSessionPorts = data.optional("discoverSessionPorts", ::readBoolean),
                    worktreeIdleDays =
                        data.optional("worktreeIdleDays") { value, path ->
                            readCount(value, path)
                                .also {
                                    if (it !in 1..365) invalid(path, "expected 1 to 365 days")
                                }
                                .toInt()
                        },
                    agentPreferences =
                        data
                            .optional("agentPreferences", ::readAgentPreferences)
                            ?.limitedTo(data.optional("onlyModels", ::readOnlyModels).orEmpty()),
                    quickReplies = data.optional("quickReplies", ::readAgentSwitches),
                    usageSources = data.optional("usageSources", ::readAgentSwitches),
                    priceOverrides = data.optional("priceOverrides", ::readPrices),
                    modelAliases = data.optional("modelAliases", ::readAliases),
                    agentDetails =
                        data.optional("agentDetails") { value, _ -> readAgentDetails(value) },
                    onlyHere =
                        data.optional("onlyHere") { value, path ->
                            readArray(value, path)
                                .mapNotNull { FollowedSetting.of(readString(it, path)) }
                                .toSet()
                        },
                )
            },
        "mcp" to ::readMcp,
    )

private fun readAgentSwitches(value: JsonElement, path: String) =
    readObject(value, path).mapValues { (agent, enabled) ->
        readBoolean(enabled, "$path.$agent")
    }

/** The most characters of a `sharedKey`, which are more than an address has. */
private const val MAX_ADDRESS = 2100

internal fun readProject(data: Fields) =
    EntityData.Project(
        name = data.text("name", ProtocolLimits.MAX_PROJECT_NAME_LENGTH),
        path = data.text("path", ProtocolLimits.MAX_PATH_LENGTH),
        trust = data.optional("trust", ::readProjectTrust),
        secretVariables =
            data.optional("env") { _, _ ->
                data
                    .list("env", max = MAX_PROJECT_VARIABLES) { variable ->
                        if ("secret" in variable.json && variable.boolean("secret"))
                            variable.string("name")
                        else null
                    }
                    .filterNotNull()
            } ?: emptyList(),
        env = data.environment(),
        sharedKey =
            data.optional("sharedKey") { value, path -> readText(value, path, MAX_ADDRESS) },
        address = data.optional("address") { value, path -> readText(value, path, MAX_ADDRESS) },
        withoutFolder = data.optional("withoutFolder", ::readBoolean) == true,
        archived = data.optional("archived", ::readBoolean) == true,
        folderMissing = data.optional("folderMissing", ::readBoolean),
        apart = data.optional("apart", ::readBoolean) == true,
        repositoryDefaults =
            data.optional("repositoryDefaults") { _, _ ->
                readRepositoryDefaults(data.fields("repositoryDefaults"))
            },
        commands =
            data.optional("commands") { _, _ ->
                data.list("commands", max = MAX_FOLDER_COMMANDS, read = ::readFolderCommand).also {
                    commands ->
                    if (commands.any { it.waitForSetup && !it.setup })
                        invalid(data.at("commands"), "only setup can delay the agent")
                    if (commands.count { it.cleanup } > 1)
                        invalid(data.at("commands"), "expected at most one cleanup command")
                    if (commands.count { it.setup } > 1)
                        invalid(data.at("commands"), "expected at most one setup command")
                }
            },
        gitText = data.optional("gitText", ::readProjectGitText),
        gitAutoPull = data.optional("gitAutoPull", ::readBoolean),
        gitAutoPullStatus = data.optional("gitAutoPullStatus", ::readGitAutoPullStatus),
        agentBrowserAccess = data.optional("agentBrowserAccess", ::readBoolean),
        titleInstructions = data.optional("titleInstructions", ::readTitleInstructions),
        startAgent = data.optional("startAgent", ::readNewSessionAgent),
        agentOverrides =
            data
                .optional("agentOverrides") { value, path ->
                    readAgentSwitches(value, path).also { choices ->
                        if (
                            choices.size > ProtocolLimits.MAX_AGENTS ||
                                choices.keys.any {
                                    !agentId.matches(it) ||
                                        it.length > ProtocolLimits.MAX_AGENT_ID_LENGTH
                                }
                        )
                            invalid(path, "expected folder agent choices")
                    }
                }
                .orEmpty(),
        startMode =
            data.optional("startMode") { value, path ->
                readText(value, path, ProtocolLimits.MAX_MODE_ID_LENGTH)
            },
        icon = data.optional("icon") { value, path -> readBounded(value, path, MAX_ICON_PATH) },
        folderMark = data.optional("folderMark", ::readFolderMark),
    )

internal fun readSession(data: Fields): EntityData.Session {
    val agent = data.string("agent")
    if (!agentId.matches(agent) || agent.length > ProtocolLimits.MAX_AGENT_ID_LENGTH) {
        invalid(
            data.at("agent"),
            "expected a lowercase ASCII word of at most ${ProtocolLimits.MAX_AGENT_ID_LENGTH} characters",
        )
    }
    val state = data.string("state")
    val archived = data.nullable("archivedAt", ::readCount)
    val tree = data.nullable("worktree") { value, path -> Fields(readObject(value, path), path) }
    val worktree =
        tree?.string("state")?.let { wire ->
            WorktreeState.entries.find { it.wire == wire } ?: WorktreeState.MISSING
        }
    return EntityData.Session(
        parent =
            data.nullable("parent") { value, path ->
                readText(value, path, ProtocolLimits.MAX_ENTITY_ID_LENGTH)
            },
        unread = "unread" in data.json && data.boolean("unread"),
        piStatus = if ("piStatus" in data.json) data.texts("piStatus", 8, 160) else null,
        fast = "fast" in data.json && data.boolean("fast"),
        contextTier = data.nullable("contextTier", ::readLevelId),
        copilotAgent = data.nullable("copilotAgent", ::readCopilotId),
        ultracode = "ultracode" in data.json && data.boolean("ultracode"),
        worktree = worktree,
        worktreeCleaned =
            worktree == WorktreeState.REMOVED && tree.optional("cleaned", ::readBoolean) == true,
        archivedAt = archived,
        pullRequest =
            data.nullable("pullRequest") { _, _ -> readSessionPull(data.fields("pullRequest")) },
        search = readSessionSearch(data),
        links = data.nullable("links") { _, _ -> readLinkSummary(data.fields("links")) },
        pinnedAt = data.nullable("pinnedAt", ::readCount).takeIf { archived == null },
        neverAutoArchive = data.optional("neverAutoArchive", ::readBoolean) ?: false,
        snoozedUntil = data.nullable("snoozedUntil", ::readCount).takeIf { archived == null },
        project = data.text("project", ProtocolLimits.MAX_ENTITY_ID_LENGTH),
        agent = agent,
        title = data.string("title"),
        state = SessionState.entries.firstOrNull { it.wire == state } ?: SessionState.IDLE,
        created = data.count("created"),
        lastActivity = data.count("lastActivity"),
        wokeAt = data.optional("wokeAt", ::readCount),
        request = data.nullable("request", ::readSessionRequest),
        mode =
            data.optional("mode") { value, path ->
                readText(value, path, ProtocolLimits.MAX_MODE_ID_LENGTH)
            },
        hold =
            data.nullable("hold") { value, path ->
                val hold = Fields(readObject(value, path), path)
                SessionHold(
                    hold.text("reason", ProtocolLimits.MAX_HOLD_REASON_LENGTH),
                    hold.count("until"),
                )
            },
        model = data.nullable("model", ::readModelId),
        thinkingLevel = data.nullable("thinkingLevel", ::readLevelId),
        context =
            data.nullable("context") { value, path ->
                val context = Fields(readObject(value, path), path)
                val limit = context.count("limit")
                if (limit == 0L) invalid(context.at("limit"), "expected a positive limit")
                SessionContext(context.count("used"), limit)
            },
        queue =
            data.optional("queue") { value, path ->
                val queue = Fields(readObject(value, path), path)
                SessionQueue(queue.count("count"), queue.count("version"))
            },
        suggestion =
            data.optional("suggestion") { value, path ->
                readText(value, path, MAX_PROMPT_SUGGESTION_LENGTH)
            },
        line = readSessionLine(data.json["line"]),
        workingSince = if ("workingSince" in data.json) data.count("workingSince") else null,
        startedBy =
            data.nullable("startedBy") { value, path ->
                readText(value, path, ProtocolLimits.MAX_ENTITY_ID_LENGTH)
            },
        schedule =
            data.nullable("schedule") { value, path ->
                readText(value, path, ProtocolLimits.MAX_ENTITY_ID_LENGTH)
            },
        kept = data.json["kept"] == JsonPrimitive(true),
        mission = data.nullable("mission", ::readSessionMission),
        background = readBackground(data),
        hasRunningSubagents = data.json["hasRunningSubagents"] == JsonPrimitive(true),
        unconfirmedCommands = data.json["unconfirmedCommands"] == JsonPrimitive(true),
        limitAction =
            data.nullable("limitWait") { value, path ->
                val action = Fields(readObject(value, path), path).string("action")
                LimitAction.entries.find { it.name.lowercase() == action } ?: LimitAction.NONE
            },
        comparison =
            data.optional("comparison") { _, _ -> readComparison(data.fields("comparison")) },
        moveProposal =
            data.optional("moveProposal") { _, _ -> readMoveProposal(data.fields("moveProposal")) },
        move = data.optional("move") { _, _ -> readSessionMove(data.fields("move")) },
        wentBack =
            data.nullable("wentBack") { _, _ ->
                WentBack(data.fields("wentBack").boolean("files"))
            },
        plan = readPlan(data.json["plan"]),
    )
}

/** Leaves out each step without words, and every step after the last that a list can have. */
private fun readPlan(value: JsonElement?): List<PlanStep> =
    (value as? JsonArray)
        .orEmpty()
        .mapNotNull { step ->
            fun word(name: String) =
                ((step as? JsonObject)?.get(name) as? JsonPrimitive)
                    ?.takeIf { it.isString }
                    ?.content
            val state = word("state")
            word("text")
                ?.takeIf { it.isNotBlank() }
                ?.let { text ->
                    PlanStep(
                        text,
                        StepState.entries.find { it.wire == state } ?: StepState.TODO,
                    )
                }
        }
        .take(MAX_PLAN_STEPS)

/** Null for a line this version does not know. */
private fun readSessionLine(value: JsonElement?): SessionLine? {
    fun field(name: String) = (value as? JsonObject)?.get(name) as? JsonPrimitive
    fun word(name: String) = field(name)?.takeIf { it.isString }?.content
    val kind = SessionLineKind.entries.find { it.wire == word("kind") } ?: return null
    val text = word("text")?.takeIf { it.length in 1..MAX_SESSION_LINE_LENGTH } ?: return null
    val files = field("files")?.takeUnless { it.isString }?.longOrNull
    return SessionLine(kind, text, files?.takeIf { it >= 2 })
}

private fun readSessionRequest(value: JsonElement, path: String): SessionRequest {
    val request = Fields(readObject(value, path), path)
    val id = request.string("id")
    if (!requestId.matches(id)) {
        invalid(
            request.at("id"),
            "expected 1 to ${ProtocolLimits.MAX_REQUEST_ID_LENGTH} ASCII letters, digits and hyphens",
        )
    }
    return SessionRequest(
        id = id,
        kind = request.text("kind", ProtocolLimits.MAX_REQUEST_KIND_LENGTH),
        at = request.count("at"),
        seq = request.count("seq"),
    )
}

private fun readProjectTrust(value: JsonElement, path: String): ProjectTrust {
    val trust = readText(value, path, ProtocolLimits.MAX_PROJECT_TRUST_LENGTH)
    return ProjectTrust.entries.firstOrNull { it.wire == trust } ?: ProjectTrust.ASK
}

private fun readEntities(value: JsonElement, path: String): List<Entity> =
    readArray(value, path).mapIndexedNotNull { index, element ->
        try {
            val entity = Fields(readObject(element, "$path[$index]"), "$path[$index]")
            val kind = entity.string("kind")
            val id = entity.text("id", ProtocolLimits.MAX_ENTITY_ID_LENGTH)
            val seq = entity.count("seq")
            val data = entity.fields("data")
            entityDataReaders[kind]?.let { read -> Entity(id, seq, read(data)) }
        } catch (_: JsonReadException) {
            null
        }
    }

internal fun readDirectorySubscribeResult(result: Fields) =
    DirectorySubscribeResult(
        epoch = result.text("epoch", ProtocolLimits.MAX_EPOCH_LENGTH),
        seq = result.count("seq"),
        reset = result.boolean("reset"),
        entities = readEntities(result.required("entities"), result.at("entities")),
    )

internal fun readDirectoryChange(data: Fields): DirectoryChange {
    val change =
        DirectoryChange(
            epoch = data.text("epoch", ProtocolLimits.MAX_EPOCH_LENGTH),
            previous = data.count("previous"),
            seq = data.count("seq"),
            entities = readEntities(data.required("entities"), data.at("entities")),
        )
    if (change.seq <= change.previous) invalid(data.at("seq"), "expected seq to be above previous")
    return change
}

internal fun directorySubscribeParams(cursor: Cursor?): JsonObject = buildJsonObject {
    if (cursor != null) {
        put(
            "cursor",
            buildJsonObject {
                put("epoch", cursor.epoch)
                put("seq", cursor.seq)
            },
        )
    }
}

/** A state this version does not know is read as [MISSING]. */
enum class WorktreeState(val wire: String) {
    READY("ready"),
    MISSING("missing"),
    REMOVED("removed"),
}

/** [name] and [provider] are what to show while the agent's list of models is not loaded. */
data class FavoriteModel(
    val agent: String,
    val model: String,
    val name: String,
    val provider: String? = null,
)

private fun readFavorite(f: Fields) =
    FavoriteModel(
        f.string("agent").also {
            if (!agentId.matches(it) || it.length > ProtocolLimits.MAX_AGENT_ID_LENGTH)
                invalid(f.at("agent"), "invalid agent id")
        },
        readModelId(f.required("model"), f.at("model")),
        f.text("name", ProtocolLimits.MAX_MODEL_NAME_LENGTH),
        f.optional("provider") { value, path ->
            readText(value, path, ProtocolLimits.MAX_MODEL_NAME_LENGTH)
        },
    )
