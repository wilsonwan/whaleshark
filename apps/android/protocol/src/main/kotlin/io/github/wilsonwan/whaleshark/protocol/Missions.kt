package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

/**
 * Feature of servers that have missions. The apps call a mission a project: a stream of work that a
 * coordinator splits into parts and gives to sessions. A `project` of the protocol is a folder.
 */
const val MISSIONS = "missions"
const val MISSION_EDITS = "mission-edits"
const val MISSION_LOOKS = "mission-looks"
const val MISSION_THREADS = "mission-threads"
const val MISSION_USAGE = "mission-usage"
const val MISSION_MOVES = "mission-moves"
const val MISSION_THREAD_EDITS = "mission-thread-edits"
const val MISSION_RULE_CHANGES = "mission-rule-changes"
const val MISSION_THREAD_ITEMS = "mission-thread-items"

/** With it, the name that a person gives the session of a thread is the name of the thread too. */
const val MISSION_THREAD_NAMES = "mission-thread-names"

const val MISSION_NOTICES = "mission-notices"
const val MISSION_PAUSE = "mission-pause"
const val MISSION_LIMITS = "mission-limits"
const val MISSION_KEPT_FILES = "mission-kept-files"
const val MISSION_MESSAGES = "mission-messages"
const val MISSION_RESTART = "mission-restart"
const val MISSION_SUGGESTIONS = "mission-suggestions"
const val MISSION_FOLDER_ASKS = "mission-folder-asks"

/** How much a mission notifies. */
enum class MissionNotices(val wire: String) {
    ALL("all"),
    COORDINATOR_AND_NEEDS_YOU("coordinator-and-needs-you"),
    COORDINATOR("coordinator"),
    NEEDS_YOU("needs-you"),
    NOTHING("nothing"),
}

private val noticesWord = Regex("[a-z-]{1,32}")

private fun Fields.notices() = optional("notify") { _, _ -> match("notify", noticesWord) }

/** Feature of servers that make a mission from only a name, and say how one began. */
const val MISSION_NAMES = "mission-names"

/** Every length is in Unicode code points. */
object MissionLimits {
    const val TITLE = 100
    const val ICON = 32
    const val GOAL = 4_000
    const val RULES = 8_000
    const val FOLDERS = 20
    const val SESSIONS = 16
    const val PARTS = 200
    const val CUT_OFF = 201
    const val PART_TITLE = 200
    const val DETAIL = 4_000
    const val NOTE = 100
    const val DECISION = 500
    const val DECISIONS = 500
    const val ASK = 500
    const val ASKS = 50
    const val ASK_FOLDERS = 5
    const val CHOICES = 3
    const val CHOICE = 60
    const val ANSWER = 4_000
    const val REACHED = 4_000
    const val FILES = 20
    const val FILE = 20_000
    const val INDEX = 6_000
    const val PULLS = 50
    const val THREADS = 100
    const val USAGE_THREADS = 200
    const val USAGE_MODELS = 8
    const val THREAD_MENTIONS = 20
    const val ABOUT = 500
    const val SUGGESTION_LINE = 200
    const val STARTS = 20
}

const val DEFAULT_MISSION_SESSIONS = 4

/** The file of the memory that every session of a mission starts with. */
const val MISSION_INDEX = "index.md"

const val DEFAULT_MISSION_RULES =
    "- Decide by yourself and write the decision down.\n" +
        "- Ask before a release, before anything that costs money, and before anything about my accounts.\n" +
        "- Merge when the checks pass.\n" +
        "- Show me what can be seen."

/** Only helps to tell missions apart, and never says anything about them. */
enum class MissionColor(val wire: String) {
    GREY("grey"),
    RED("red"),
    ORANGE("orange"),
    BROWN("brown"),
    GREEN("green"),
    TEAL("teal"),
    BLUE("blue"),
    PURPLE("purple"),
    PINK("pink"),
}

/** The mission of a session and the part it works on, which is null for the coordinator. */
data class SessionMission(val id: String, val part: String? = null)

/**
 * A thread as it was called when the item was written. Its [id] is that of its part, and [session]
 * is the one that worked on it then. Only the act `suggested` has an [about], one line for the row.
 */
data class ThreadMention(
    val id: String,
    val session: String?,
    val title: String,
    val about: String? = null,
)

/**
 * A file that a [thread] made or changed. The [path] is relative to the folder of the [session],
 * the [size] is the one when it was told, and a null [mediaType] is not known. A [change] that this
 * version does not know is read as modified.
 */
data class NewsFile(
    val thread: String,
    val session: String,
    val path: String,
    val change: ChangeKind,
    val size: Long,
    val mediaType: String?,
)

/**
 * What happened since the coordinator was woken up last, the [threads] that it is about, and the
 * [files] that came out of these. There were [moreFiles] beside those.
 */
data class MissionNews(
    val reported: Long,
    val merged: Long,
    val decided: Long,
    val threads: List<ThreadMention> = emptyList(),
    val files: List<NewsFile> = emptyList(),
    val moreFiles: Long = 0,
) {
    /** Each thread has its first place and is called what it was called last. */
    operator fun plus(other: MissionNews) =
        MissionNews(
            reported + other.reported,
            merged + other.merged,
            decided + other.decided,
            (threads + other.threads).associateBy { it.id }.values.toList(),
            files + other.files,
            moreFiles + other.moreFiles,
        )
}

/** A null [model] or [thinkingLevel] is the default. */
data class MissionAgent(
    val agent: String,
    val model: String? = null,
    val thinkingLevel: String? = null,
)

/**
 * The [folders] are ids of projects of the directory, and the coordinator works in the first. A
 * server with [MISSION_NAMES] makes a mission from an empty [goal] or without folders too.
 */
data class MissionPlan(
    val title: String,
    val icon: String,
    val goal: String,
    val folders: List<String>,
    val coordinator: MissionAgent,
    val worker: MissionAgent,
    val endless: Boolean = false,
    val maxSessions: Int = DEFAULT_MISSION_SESSIONS,
    val rules: String = DEFAULT_MISSION_RULES,
    /** The most that its sessions may have, or null for the default of the computer. */
    val mode: PermissionMode? = null,
    /** Null for none, and for a word this version does not know. */
    val color: MissionColor? = null,
)

/** How the coordinator checked that the goal is reached, and what could come [next]. */
data class MissionReached(val at: Long, val how: String, val next: List<String>)

/** What the server filled in because the person gave none. */
enum class StandIn(val wire: String) {
    GOAL("goal"),
    FOLDER("folder"),
}

/** How a mission began. A word this version does not know is read as [WAITS]. */
enum class MissionOpening(val wire: String) {
    WAITS("waits"),
    BEGINS("begins"),
}

/** A folder that was removed from the server, with the name it had last. */
data class GoneFolder(val id: String, val name: String)

/** All times are in milliseconds since the epoch. */
data class Mission(
    val id: String,
    val plan: MissionPlan,
    val reached: MissionReached?,
    /** The session of the coordinator, or null until it has a new one. */
    val session: String?,
    /** The decisions made after this were not seen yet. */
    val seenAt: Long,
    val createdAt: Long,
    val updatedAt: Long,
    val archivedAt: Long?,
    /** See [EntityData.Mission.notify]. */
    val notify: String? = null,
    val standIn: Set<StandIn> = emptySet(),
    /** Null for a mission whose coordinator began at once, or that is older. */
    val opening: MissionOpening? = null,
    val color: MissionColor? = null,
    /** Since when it is paused, or null, also from a server without [MISSION_PAUSE]. */
    val pausedAt: Long? = null,
    /**
     * Whether its sessions go on by themselves after a usage limit. Null from a server without
     * [MISSION_LIMITS].
     */
    val continueAfterLimit: Boolean? = null,
    /** Whether it writes to other missions and they to it. Null without [MISSION_MESSAGES]. */
    val projectMessages: Boolean? = null,
    /** The folders of it that were removed since, which are not in those of the [plan]. */
    val goneFolders: List<GoneFolder> = emptyList(),
)

/** A state this version does not know is read as [NEXT]. */
enum class PartState(val wire: String) {
    NEXT("next"),
    WORKING("working"),
    CHECKING("checking"),
    DONE("done"),
}

data class MissionPart(
    val id: String,
    val title: String,
    val state: PartState,
    val note: String,
    val session: String?,
    /** The other computer that it was started on. [session] is null then. */
    val on: ThreadElsewhere? = null,
    val pulls: List<Long>,
    val updatedAt: Long,
    /** What its agent is told to do. */
    val detail: String = "",
)

/** A part of the plan with a local session or none. */
fun MissionPart(
    id: String,
    title: String,
    state: PartState,
    note: String,
    session: String?,
    pulls: List<Long>,
    updatedAt: Long,
) = MissionPart(id, title, state, note, session, null, pulls, updatedAt)

data class MissionDecision(
    val id: String,
    val what: String,
    val instead: String,
    val undo: String,
    /** Whether the person may see it differently, and has not said yet that it can stay. */
    val differs: Boolean,
    val at: Long,
)

/** Something the coordinator wants from the person. */
data class MissionAsk(
    val id: String,
    /** Whether it is a result to look at, and not a question. */
    val look: Boolean,
    val blocks: Boolean,
    val text: String,
    val choices: List<String>,
    val part: String?,
    val session: String?,
    val item: String?,
    val at: Long,
    val folder: FolderAsk? = null,
)

/**
 * What an ask for a folder is about. The person allows one of the [places] for the thread called
 * [title], which either [starts] then or gets one more folder. A new thread is to have a [worktree]
 * of its own where the folder has Git.
 */
data class FolderAsk(
    val title: String,
    val starts: Boolean,
    val places: List<AskedFolder>,
    val worktree: Boolean,
)

data class AskedFolder(val path: String, val git: Boolean)

data class MissionFile(val name: String, val updatedAt: Long)

data class MissionText(val name: String, val updatedAt: Long, val text: String)

/**
 * One change that the coordinator made to the rules. [added] and [removed] are the lines that came
 * in and went out, or empty.
 */
data class RulesChange(
    val change: String,
    val added: String,
    val removed: String,
    val undone: Boolean,
)

/** The [decisions] have the newest first. */
data class MissionDetail(
    val mission: Mission,
    val parts: List<MissionPart>,
    val decisions: List<MissionDecision>,
    val asks: List<MissionAsk>,
    val files: List<MissionFile>,
)

/** Where a thread stands. A state this version does not know is read as [IDLE]. */
enum class MissionThreadState(val wire: String) {
    ARCHIVED("archived"),
    RESOLVED("resolved"),
    QUEUED("queued"),
    SUGGESTED("suggested"),
    WAITING("waiting"),
    WORKING("working"),
    LANDING("landing"),
    REVIEW("review"),
    IDLE("idle"),
}

/**
 * What is known of a thread that has not started. [card] is the newest item of the coordinator's
 * chat that suggests it, or null when no item does. A thread that is [starting] is still
 * [MissionThreadState.QUEUED], and one whose last start [failed] says why in its `about`.
 */
data class ThreadSuggestion(
    val card: String?,
    val starting: Boolean = false,
    val failed: Boolean = false,
)

/**
 * The other computer that a thread runs on. [session] is its session there, or null while nobody
 * knows whether it began. An [unreachable] computer cannot be reached now, and the thread goes on.
 */
data class ThreadElsewhere(
    val computer: String,
    val name: String,
    val session: String?,
    val unreachable: Boolean = false,
) {
    /** Whether the server of the project means the session of this thread by [id]. */
    fun isSession(id: String) =
        session != null && AwaySession.ofSender(id) == AwaySession(computer, session)
}

/** How a thread stands after a press. A state this version does not know is read as `IDLE`. */
data class StartedThread(val id: String, val state: MissionThreadState)

data class ListedThread(val id: String, val thread: EntityData.MissionThread)

/** The [threads] have the one made last first. A null [next] says that this is the last page. */
data class ThreadPage(val threads: List<ListedThread>, val next: Long?)

/**
 * What a coordinator or a thread used, with its subagents. The [models] with the most come first.
 */
data class MissionShare(val figures: UsageFigures, val models: List<UsedModel>)

data class ThreadUsage(
    val id: String,
    val title: String,
    val session: String?,
    val share: MissionShare,
)

/**
 * The [threads] have the largest first. One that used nothing has no row, unless it was asked for.
 * [others] is what belongs to the mission and is in no row, or null when there is nothing.
 */
data class MissionUsage(
    val totals: UsageFigures,
    val coordinator: MissionShare,
    val threads: List<ThreadUsage>,
    val others: UsageFigures?,
    val pricesAsOf: String?,
    val overridden: Long,
)

private val missionId = Regex("[A-Za-z0-9_-]{22}")
private val missionFile = Regex("[a-z0-9][a-z0-9-]{0,59}\\.md")

fun isMissionId(id: String) = missionId.matches(id)

internal fun readMissionId(value: JsonElement, path: String) =
    readString(value, path).also { if (!isMissionId(it)) invalid(path, "expected a mission id") }

private fun entity(value: JsonElement, path: String) =
    readText(value, path, Limits.MAX_ENTITY_ID_LENGTH)

private fun Fields.id() = readMissionId(required("id"), at("id"))

internal fun readSessionMission(value: JsonElement, path: String): SessionMission {
    val f = Fields(readObject(value, path), path)
    return SessionMission(f.id(), f.nullable("part", ::readMissionId))
}

internal fun readMissionNews(value: JsonElement, path: String): MissionNews {
    val f = Fields(readObject(value, path), path)
    return MissionNews(
        f.count("reported"),
        f.count("merged"),
        f.count("decided"),
        f.optional("threads") { _, _ -> f.threadMentions() }.orEmpty(),
        (f.json["files"] as? JsonArray).orEmpty().mapNotNull(::readNewsFile),
        f.optional("moreFiles", ::readCount) ?: 0,
    )
}

/** Null for one that cannot be read, so that the message about it stays. */
private fun readNewsFile(value: JsonElement): NewsFile? =
    try {
        val f = Fields(readObject(value, ""), "")
        val change = f.string("change")
        NewsFile(
            readMissionId(f.required("thread"), "thread"),
            f.text("session", Limits.MAX_ENTITY_ID_LENGTH),
            f.string("path").also { if (!validFilePath(it)) invalid("path", "expected a path") },
            if (change == "added") ChangeKind.ADDED else ChangeKind.MODIFIED,
            f.count("size"),
            f.nullable("mediaType", ::readString),
        )
    } catch (_: JsonReadException) {
        null
    }

internal fun Fields.threadMentions() =
    list("threads", min = 1, max = MissionLimits.THREAD_MENTIONS) {
        ThreadMention(
            it.id(),
            it.nullable("session", ::entity),
            it.text("title", MissionLimits.PART_TITLE),
            it.optional("about") { _, _ -> it.suggestionLine() },
        )
    }

/** A word this version does not know, and anything that is no word, is read as no colour. */
private fun Fields.missionColor(): MissionColor? {
    val word = (json["color"] as? JsonPrimitive)?.takeIf { it.isString }?.content
    return MissionColor.entries.find { it.wire == word }
}

private fun Fields.suggestionLine() =
    text("about", MissionLimits.SUGGESTION_LINE).also {
        if ('\n' in it || '\r' in it) invalid(at("about"), "expected one line")
    }

private fun readSuggestion(value: JsonElement, path: String): ThreadSuggestion {
    val f = Fields(readObject(value, path), path)
    return ThreadSuggestion(
        f.nullable("card") { card, at -> readText(card, at, Limits.MAX_ITEM_ID_LENGTH) },
        f.optional("starting", ::readBoolean) ?: false,
        f.optional("failed", ::readBoolean) ?: false,
    )
}

private fun readElsewhere(value: JsonElement, path: String): ThreadElsewhere {
    val f = Fields(readObject(value, path), path)
    return ThreadElsewhere(
        f.string("computer"),
        f.text("name", Limits.MAX_MACHINE_NAME_LENGTH),
        f.nullable("session") { session, at -> readText(session, at, MAX_AWAY_SESSION_LENGTH) },
        f.optional("unreachable", ::readBoolean) ?: false,
    )
}

private fun Fields.threadState(): MissionThreadState {
    val state = string("state")
    return MissionThreadState.entries.find { it.wire == state } ?: MissionThreadState.IDLE
}

internal fun readMissionData(f: Fields) =
    EntityData.Mission(
        f.text("title", MissionLimits.TITLE),
        f.bounded("icon", 2 * MissionLimits.ICON),
        f.string("state") == "reached",
        f.nullable("session", ::entity),
        f.count("done"),
        f.count("total"),
        f.count("needsYou"),
        f.count("newDecisions"),
        f.count("createdAt"),
        f.count("updatedAt"),
        f.nullable("archivedAt", ::readCount),
        f.notices(),
        f.missionColor(),
        f.nullable("pausedAt", ::readCount),
        f.optional("cutOff") { _, _ ->
                f.texts("cutOff", MissionLimits.CUT_OFF, Limits.MAX_ENTITY_ID_LENGTH)
            }
            .orEmpty(),
        f.optional("newsWaiting", ::readCount) ?: 0,
        f.libraryState(),
        f.nullable("silentSince", ::readCount),
        f.optional("hasAsks", ::readBoolean) ?: false,
    )

internal fun readMissionThread(f: Fields) =
    EntityData.MissionThread(
        readMissionId(f.required("mission"), f.at("mission")),
        f.text("title", MissionLimits.PART_TITLE),
        f.threadState(),
        f.count("since"),
        f.nullable("session", ::entity),
        f.bounded("about", MissionLimits.ABOUT),
        f.string("origin"),
        f.nullable("resolvedAt", ::readCount),
        f.nullable("resolvedBy", ::readString),
        f.count("createdAt"),
        f.optional("suggestion", ::readSuggestion),
        f.optional("on", ::readElsewhere),
    )

private fun Fields.agent(key: String): MissionAgent {
    val f = fields(key)
    return MissionAgent(
        f.text("agent", Limits.MAX_AGENT_ID_LENGTH),
        f.nullable("model", ::readModelId),
        f.nullable("thinkingLevel", ::readLevelId),
    )
}

private fun Fields.standIn(): Set<StandIn> {
    val words = (json["standIn"] as? JsonArray).orEmpty().map { (it as? JsonPrimitive)?.content }
    return StandIn.entries.filter { it.wire in words }.toSet()
}

private fun Fields.goneFolders(): List<GoneFolder> =
    try {
        optional("goneFolders") { _, _ ->
                list("goneFolders", max = MissionLimits.FOLDERS) {
                    GoneFolder(
                        entity(it.required("id"), it.at("id")),
                        it.text("name", Limits.MAX_PROJECT_NAME_LENGTH),
                    )
                }
            }
            .orEmpty()
    } catch (_: JsonReadException) {
        emptyList()
    }

private fun Fields.opening() =
    optional("opening", ::readString)?.let { word ->
        MissionOpening.entries.find { it.wire == word } ?: MissionOpening.WAITS
    }

private fun readMission(f: Fields) =
    Mission(
        f.id(),
        MissionPlan(
            f.text("title", MissionLimits.TITLE),
            f.bounded("icon", MissionLimits.ICON),
            f.text("goal", MissionLimits.GOAL),
            f.texts("folders", MissionLimits.FOLDERS, Limits.MAX_ENTITY_ID_LENGTH),
            f.agent("coordinator"),
            f.agent("worker"),
            f.boolean("endless"),
            f.count("maxSessions").coerceIn(1, MissionLimits.SESSIONS.toLong()).toInt(),
            f.bounded("rules", MissionLimits.RULES),
            color = f.missionColor(),
        ),
        f.nullable("reached") { value, path ->
            val reached = Fields(readObject(value, path), path)
            MissionReached(
                reached.count("at"),
                reached.text("how", MissionLimits.REACHED),
                reached.texts("next", MissionLimits.CHOICES, MissionLimits.ASK),
            )
        },
        f.nullable("session", ::entity),
        f.count("seenAt"),
        f.count("createdAt"),
        f.count("updatedAt"),
        f.nullable("archivedAt", ::readCount),
        f.notices(),
        f.standIn(),
        f.opening(),
        f.missionColor(),
        f.nullable("pausedAt", ::readCount),
        (f.json["continueAfterLimit"] as? JsonPrimitive)?.takeUnless { it.isString }?.booleanOrNull,
        f.optional("projectMessages") { _, _ -> f.boolean("projectMessages") },
        f.goneFolders(),
    )

private fun readPart(f: Fields): MissionPart {
    val state = f.string("state")
    return MissionPart(
        f.id(),
        f.text("title", MissionLimits.PART_TITLE),
        PartState.entries.find { it.wire == state } ?: PartState.NEXT,
        f.bounded("note", MissionLimits.NOTE),
        f.nullable("session", ::entity),
        f.optional("on", ::readElsewhere),
        f.listKept("pullRequests", MissionLimits.PULLS) { it.count("number") },
        f.count("updatedAt"),
        if ("detail" in f.json) f.bounded("detail", MissionLimits.DETAIL) else "",
    )
}

private fun readDecision(f: Fields) =
    MissionDecision(
        f.id(),
        f.text("what", MissionLimits.DECISION),
        f.bounded("instead", MissionLimits.DECISION),
        f.bounded("undo", MissionLimits.DECISION),
        f.boolean("differs"),
        f.count("at"),
    )

private fun readAsk(f: Fields) =
    MissionAsk(
        f.id(),
        f.string("kind") == "look",
        "blocks" in f.json && f.boolean("blocks"),
        f.text("text", MissionLimits.ASK),
        f.texts("choices", MissionLimits.CHOICES, MissionLimits.CHOICE),
        f.nullable("part", ::readMissionId),
        f.nullable("session", ::entity),
        f.nullable("item") { value, path -> readText(value, path, Limits.MAX_ITEM_ID_LENGTH) },
        f.count("at"),
        f.optional("folder", ::readFolderAsk),
    )

/** Null for one that cannot be read, so that the ask is a question like any other. */
private fun readFolderAsk(value: JsonElement, path: String): FolderAsk? =
    try {
        val f = Fields(readObject(value, path), path)
        FolderAsk(
            f.text("title", MissionLimits.PART_TITLE),
            f.boolean("starts"),
            f.list("places", min = 1, max = MissionLimits.ASK_FOLDERS) {
                AskedFolder(it.realPath("path"), it.boolean("git"))
            },
            f.boolean("worktree"),
        )
    } catch (_: JsonReadException) {
        null
    }

private fun readShare(f: Fields) =
    MissionShare(
        readFigures(f),
        f.list("models", max = MissionLimits.USAGE_MODELS, read = ::readUsedModel),
    )

private fun readThreadUsage(f: Fields) =
    ThreadUsage(
        f.id(),
        f.text("title", MissionLimits.PART_TITLE),
        f.nullable("session", ::entity),
        readShare(f),
    )

private fun readUsage(f: Fields) =
    MissionUsage(
        readFigures(f.fields("totals")),
        readShare(f.fields("coordinator")),
        f.listKept("threads", MissionLimits.USAGE_THREADS, ::readThreadUsage),
        f.nullable("others") { _, _ -> readFigures(f.fields("others")) },
        f.nullable("pricesAsOf", ::readString),
        f.count("overridden"),
    )

internal fun readRulesChange(f: Fields) =
    RulesChange(
        readMissionId(f.required("change"), f.at("change")),
        f.bounded("added", Limits.MAX_RULES_SHOWN_LENGTH),
        f.bounded("removed", Limits.MAX_RULES_SHOWN_LENGTH),
        f.boolean("undone"),
    )

private fun Fields.fileName() = match("name", missionFile)

private fun readDetail(f: Fields) =
    MissionDetail(
        readMission(f.fields("mission")),
        f.listKept("parts", MissionLimits.PARTS, ::readPart),
        f.listKept("decisions", MissionLimits.DECISIONS, ::readDecision),
        f.listKept("asks", MissionLimits.ASKS, ::readAsk),
        f.listKept("files", MissionLimits.FILES) {
            MissionFile(it.fileName(), it.count("updatedAt"))
        },
    )

private fun MissionAgent.json() = buildJsonObject {
    put("agent", agent)
    put("model", model)
    put("thinkingLevel", thinkingLevel)
}

private fun call(id: String, build: JsonObjectBuilder.() -> Unit = {}) = buildJsonObject {
    put("id", id.also { require(isMissionId(it)) })
    build()
}

private fun JsonObjectBuilder.putFolders(folders: List<String>) {
    putJsonArray("folders") { folders.forEach { add(entityId(it)) } }
}

object Missions {
    private val creating = SessionMethod("missions.create") { readMission(it.fields("mission")) }
    private val updating = SessionMethod("missions.update") { readMission(it.fields("mission")) }
    private val getting = SessionMethod("missions.get", ::readDetail)
    private val listing =
        SessionMethod("missions.threads") { f ->
            ThreadPage(
                f.listKept("threads", MissionLimits.THREADS) {
                    ListedThread(it.id(), readMissionThread(it))
                },
                f.nullable("next", ::readCount),
            )
        }
    private val using = SessionMethod("missions.usage", ::readUsage)
    private val changingThread = SessionMethod("missions.changeThread") { Unit }
    private val startingThreads =
        SessionMethod("missions.startThreads") { f ->
            f.list("threads", min = 1, max = MissionLimits.STARTS) {
                StartedThread(it.id(), it.threadState())
            }
        }
    private val changingTask = SessionMethod("missions.changeTask") { Unit }
    private val addingSession =
        SessionMethod("missions.addSession") {
            readMissionId(it.required("thread"), it.at("thread"))
        }
    private val takingOut = SessionMethod("missions.takeOut") { Unit }
    private val undoingRules =
        SessionMethod("missions.undoRules") { readMission(it.fields("mission")) }
    private val archiving = SessionMethod("missions.archive") { readMission(it.fields("mission")) }
    private val pausing = SessionMethod("missions.pause") { readMission(it.fields("mission")) }
    private val continuing = SessionMethod("missions.goOn") { Unit }
    private val telling = SessionMethod("missions.tellNews") { Unit }
    private val restarting = SessionMethod("missions.restartCoordinator") { Unit }
    private val answering = SessionMethod("missions.answer") { Unit }
    private val keeping = SessionMethod("missions.keepDecision") { Unit }
    private val seeing = SessionMethod("missions.seen") { Unit }
    private val reading =
        SessionMethod("missions.readFile") {
            MissionText(
                it.fileName(),
                it.count("updatedAt"),
                it.bounded("text", MissionLimits.FILE),
            )
        }
    private val writing = SessionMethod("missions.writeFile") { Unit }

    internal val methods =
        listOf(
            creating,
            updating,
            getting,
            listing,
            using,
            changingThread,
            startingThreads,
            changingTask,
            addingSession,
            takingOut,
            undoingRules,
            archiving,
            pausing,
            continuing,
            telling,
            restarting,
            answering,
            keeping,
            seeing,
            reading,
            writing,
        )

    /**
     * Makes a mission and its coordinator. An empty goal and no folders are left out, which only a
     * server with [MISSION_NAMES] takes. Without a goal it has no end. Only a server with
     * [MISSION_LOOKS] takes a color. The coordinator waits for the [files] the app will add before
     * its first turn. Older servers ignore the count. With [nameOnly], the app sends only the name,
     * look and agents and lets the server choose the other defaults.
     */
    fun create(plan: MissionPlan, files: Int = 0, nameOnly: Boolean = false) =
        SessionCall(
            creating,
            buildJsonObject {
                require(files in 0..LibraryLimits.FILES)
                put("title", plan.title)
                put("icon", plan.icon)
                plan.color?.let { put("color", it.wire) }
                put("coordinator", plan.coordinator.json())
                put("worker", plan.worker.json())
                if (!nameOnly) {
                    if (plan.goal.isNotEmpty()) put("goal", plan.goal)
                    put("endless", plan.endless || plan.goal.isEmpty())
                    if (plan.folders.isNotEmpty()) putFolders(plan.folders)
                    put("maxSessions", plan.maxSessions)
                    put("rules", plan.rules)
                    plan.mode?.let { put("mode", it.wire) }
                    if (files > 0) put("files", files)
                }
            },
        )

    /**
     * Only for a server with [MISSION_NOTICES]. [expected] is the word it had, which only a server
     * with [MISSION_EDITS] takes, here and below.
     */
    fun notify(id: String, notices: MissionNotices, expected: String? = null) =
        SessionCall(
            updating,
            call(id) {
                put("notify", notices.wire)
                if (expected != null) putJsonObject("ifUnchanged") { put("notify", expected) }
            },
        )

    /**
     * Sending the current folders again clears [Mission.goneFolders]. The server checks [expected]
     * against the folders that remain.
     */
    fun folders(id: String, folders: List<String>, expected: List<String>? = null) =
        SessionCall(
            updating,
            call(id) {
                putFolders(folders)
                if (expected != null) putJsonObject("ifUnchanged") { putFolders(expected) }
            },
        )

    /** A first goal may have the very words that the server put there in its place. */
    fun goal(id: String, goal: String, expected: String? = null) =
        SessionCall(
            updating,
            call(id) {
                put("goal", goal)
                if (expected != null) putJsonObject("ifUnchanged") { put("goal", expected) }
            },
        )

    fun worker(id: String, next: MissionAgent, expected: MissionAgent? = null) =
        SessionCall(
            updating,
            call(id) {
                put("worker", next.json())
                if (expected != null)
                    putJsonObject("ifUnchanged") { put("worker", expected.json()) }
            },
        )

    /**
     * Sets whether its sessions go on by themselves after a usage limit. Only for a server with
     * [MISSION_LIMITS].
     */
    fun continueAfterLimit(id: String, continues: Boolean, expected: Boolean? = null) =
        SessionCall(
            updating,
            call(id) {
                put("continueAfterLimit", continues)
                if (expected != null)
                    putJsonObject("ifUnchanged") { put("continueAfterLimit", expected) }
            },
        )

    /**
     * Lets it write to other missions and they to it, or not. It fails with `conflict` when that
     * already stands so. Only for a server with [MISSION_MESSAGES].
     */
    fun messages(id: String, allowed: Boolean) =
        SessionCall(
            updating,
            call(id) {
                put("projectMessages", allowed)
                putJsonObject("ifUnchanged") { put("projectMessages", !allowed) }
            },
        )

    /**
     * Sends what differs from [before], but not the coordinator, or null without a difference. A
     * color that was none is not checked, because the server may have a word this version ignores.
     */
    fun change(
        id: String,
        before: MissionPlan,
        plan: MissionPlan,
        checkOriginal: Boolean = false,
    ): SessionCall<Mission>? {
        fun changed(field: (MissionPlan) -> Any) = field(before) != field(plan)
        fun JsonObjectBuilder.fields(value: MissionPlan) {
            if (changed { it.title }) put("title", value.title)
            if (changed { it.icon }) put("icon", value.icon)
            if (changed { it.goal }) put("goal", value.goal)
            if (changed { it.endless }) put("endless", value.endless)
            if (changed { it.folders }) putFolders(value.folders)
            if (changed { it.worker }) put("worker", value.worker.json())
            if (changed { it.maxSessions }) put("maxSessions", value.maxSessions)
            if (changed { it.rules }) put("rules", value.rules)
        }
        val params =
            call(id) {
                fields(plan)
                if (changed { it.color?.wire.orEmpty() }) put("color", plan.color?.wire.orEmpty())
                if (checkOriginal)
                    putJsonObject("ifUnchanged") {
                        fields(before)
                        if (before.color != null && before.color != plan.color)
                            put("color", before.color.wire)
                    }
            }
        return if (params.keys.any { it != "id" && it != "ifUnchanged" })
            SessionCall(updating, params)
        else null
    }

    /**
     * Changes only the title. With [expected] it fails with `conflict` when the title is no longer
     * that one, which only a server with [MISSION_EDITS] takes.
     */
    fun rename(id: String, title: String, expected: String? = null) =
        SessionCall(
            updating,
            call(id) {
                put("title", title)
                if (expected != null) putJsonObject("ifUnchanged") { put("title", expected) }
            },
        )

    /**
     * Changes only what is not null: the [icon], an emoji or empty for none, and the [color], the
     * word of a [MissionColor] or empty for none. Only a server with [MISSION_LOOKS] takes a color.
     */
    fun look(
        id: String,
        icon: String? = null,
        color: String? = null,
        expectedIcon: String? = null,
        expectedColor: String? = null,
    ) =
        SessionCall(
            updating,
            call(id) {
                require(icon != null || color != null)
                icon?.let { put("icon", it) }
                color?.let { put("color", it) }
                if (expectedIcon != null || expectedColor != null)
                    putJsonObject("ifUnchanged") {
                        if (icon != null) expectedIcon?.let { put("icon", it) }
                        if (color != null) expectedColor?.let { put("color", it) }
                    }
            },
        )

    fun get(id: String) = SessionCall(getting, call(id))

    /**
     * Reads every thread of the mission in pages, also those that the directory does not hold.
     * [before] is the `next` of the page before. Only for a server with [MISSION_THREADS].
     */
    fun threads(id: String, before: Long? = null, limit: Int? = null) =
        SessionCall(
            listing,
            call(id) {
                before?.let { put("before", it) }
                limit?.let { put("limit", it.also { require(it in 1..MissionLimits.THREADS) }) }
            },
        )

    /**
     * Reads what the coordinator and each thread used in the turns that ended from [since] on and
     * before [until], in milliseconds since the epoch. With [thread], only that one has a row. Only
     * for a server with [MISSION_USAGE].
     */
    fun usage(id: String, since: Long? = null, until: Long? = null, thread: String? = null) =
        SessionCall(
            using,
            call(id) {
                require(since == null || until == null || since < until)
                since?.let { put("since", it) }
                until?.let { put("until", it) }
                thread?.let { put("thread", it.also { require(isMissionId(it)) }) }
            },
        )

    /**
     * Resolves a thread, or opens it again. Its session goes on to exist as it is. Only for a
     * server with [MISSION_THREAD_EDITS].
     */
    fun resolveThread(id: String, thread: String, resolved: Boolean) =
        changeThread(id, thread, "resolved", resolved)

    /**
     * Turns down a thread that has not started, or brings it back. Only for a server with
     * [MISSION_THREAD_EDITS].
     */
    fun dismissThread(id: String, thread: String, dismissed: Boolean) =
        changeThread(id, thread, "dismissed", dismissed)

    private fun changeThread(id: String, thread: String, key: String, value: Boolean) =
        SessionCall(
            changingThread,
            call(id) {
                put("thread", thread)
                put(key, value)
            },
        )

    /**
     * Starts suggested [threads]. One without room waits in line. One that has started stays as it
     * is. Only for a server with [MISSION_SUGGESTIONS].
     */
    fun startThreads(id: String, threads: List<String>): SessionCall<List<StartedThread>> {
        require(threads.size in 1..MissionLimits.STARTS && threads.toSet().size == threads.size)
        return SessionCall(
            startingThreads,
            call(id) { putJsonArray("threads") { threads.forEach(::add) } },
        )
    }

    /**
     * Changes the [task] of a suggestion. With [before], the server refuses when the task is not
     * that any more. Only for a server with [MISSION_SUGGESTIONS].
     */
    fun changeTask(id: String, thread: String, task: String, before: String? = null) =
        SessionCall(
            changingTask,
            call(id) {
                put("thread", thread)
                put("task", task)
                before?.let { put("ifUnchanged", it) }
            },
        )

    /**
     * Makes the [session] a thread and gives the id of that thread, also when it is one already.
     * Without [lowerMode] the server refuses with `mode_too_high` a session that may do more than
     * the mission allows. Only for a server with [MISSION_MOVES], as the one below.
     */
    fun addSession(id: String, session: String, lowerMode: Boolean = false) =
        SessionCall(
            addingSession,
            call(id) {
                put("session", entityId(session))
                if (lowerMode) put("lowerMode", true)
            },
        )

    /** Takes a thread out that was moved in. */
    fun takeOut(id: String, thread: String) =
        SessionCall(
            takingOut,
            call(id) { put("thread", thread.also { require(isMissionId(it)) }) },
        )

    /**
     * Takes back one [change] that the coordinator made to the rules. Only for a server with
     * [MISSION_RULE_CHANGES].
     */
    fun undoRules(id: String, change: String) =
        SessionCall(
            undoingRules,
            call(id) { put("change", change.also { require(isMissionId(it)) }) },
        )

    /** Stops its sessions and puts it away with them, or brings it back. */
    fun archive(id: String, archived: Boolean) =
        SessionCall(archiving, call(id) { put("archived", archived) })

    /**
     * Stops its sessions and lets nothing start in it, or resumes it. Only for a server with
     * [MISSION_PAUSE], as the two below.
     */
    fun pause(id: String, paused: Boolean) =
        SessionCall(pausing, call(id) { put("paused", paused) })

    /** Lets the [sessions] go on that a pause cut off, or all of them with null. */
    fun goOn(id: String, sessions: List<String>? = null) =
        SessionCall(
            continuing,
            call(id) {
                if (sessions != null) {
                    require(sessions.size in 1..MissionLimits.CUT_OFF)
                    putJsonArray("sessions") { sessions.forEach { add(entityId(it)) } }
                }
            },
        )

    /** Tells the coordinator the news that waits now. */
    fun tellNews(id: String) = SessionCall(telling, call(id))

    /**
     * Ends the agent of the coordinator and lets it go on in the same conversation. Only for a
     * server with [MISSION_RESTART].
     */
    fun restartCoordinator(id: String) = SessionCall(restarting, call(id))

    /** Closes the [ask]. The coordinator is told the answer, unless [text] is null. */
    fun answer(id: String, ask: String, text: String?) =
        SessionCall(
            answering,
            call(id) {
                put("ask", ask)
                if (text != null) put("text", text)
            },
        )

    /**
     * Allows the folder at [path] for the thread that an [ask] with a [FolderAsk] names, or says no
     * with null. A [worktree] of null is as proposed.
     */
    fun answerFolder(id: String, ask: String, path: String?, worktree: Boolean? = null) =
        SessionCall(
            answering,
            call(id) {
                put("ask", ask)
                putJsonObject("folder") {
                    put("path", path)
                    if (worktree != null) put("worktree", worktree)
                }
            },
        )

    /**
     * Gives the project the [folders]. With [before] it fails with `conflict` when they are no
     * longer those, which only a server with [MISSION_EDITS] takes.
     */
    fun giveFolders(id: String, folders: List<String>, before: List<String>? = null) =
        SessionCall(
            updating,
            call(id) {
                putFolders(folders)
                if (before != null) putJsonObject("ifUnchanged") { putFolders(before) }
            },
        )

    /** Says that a decision can stay as it is. */
    fun keep(id: String, decision: String) =
        SessionCall(keeping, call(id) { put("decision", decision) })

    /** Marks the decisions made up to [at] as seen. */
    fun seen(id: String, at: Long) = SessionCall(seeing, call(id) { put("at", at) })

    fun readFile(id: String, name: String) = SessionCall(reading, call(id) { put("name", name) })

    /**
     * Writes a file of the memory, or removes it with a null [text]. It fails with `conflict` when
     * the file is no longer that of [ifUpdatedAt], where null is a file that is not there.
     */
    fun writeFile(id: String, name: String, text: String?, ifUpdatedAt: Long?) =
        SessionCall(
            writing,
            call(id) {
                put("name", name)
                put("text", text)
                put("ifUpdatedAt", ifUpdatedAt)
            },
        )
}
