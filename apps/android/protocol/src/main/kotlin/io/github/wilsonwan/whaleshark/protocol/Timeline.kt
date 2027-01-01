package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** [encodedBytes] includes fields this version does not understand. */
data class TimelineItem(
    val id: String,
    val seq: Long,
    val rev: Long,
    val time: Long,
    val content: ItemContent,
    val encodedBytes: Int,
)

const val QUOTE_PLACES = "quote-places"

data class QuoteLink(val item: String, val seq: Long, val start: Int, val end: Int)

/** What the coordinator added in [note] to words of the person that it passed on. */
data class Forwarded(val note: String?)

/** The agent that answered or dismissed a question. Its session is null if unreadable. */
data class AnsweredBy(val session: String?)

/** The person started the thread from a suggestion, maybe after they [changed] its task. */
data class StartedSuggestion(val changed: Boolean)

private const val MAX_FORWARDED_NOTE = 20_000

/** A thread that the words of the person name with "@". The [name] is as it stands in the text. */
data class NamedThread(val id: String, val name: String)

private const val MAX_NAMED_THREADS = 20
private const val MAX_THREAD_NAME = 210

/** The model and the thinking level a turn runs on, each null for the default. */
data class TurnModel(val model: String?, val effort: String?)

sealed interface ItemContent {
    data object Unknown : ItemContent

    data class User(
        val text: String,
        val attachments: List<Attachment> = emptyList(),
        val automatic: String? = null,
        val automaticId: String? = null,
        /** The session whose agent sent it, or null when the person did. */
        val from: String? = null,
        /** Set when the server wrote it to wake the coordinator of a mission. */
        val news: MissionNews? = null,
        val quotes: List<QuoteLink> = emptyList(),
        /** Set when the coordinator of a project passed on what the person wrote. */
        val forwarded: Forwarded? = null,
        /** Whether the message carries the settings for a new turn. */
        val startsTurn: Boolean = false,
        /** The threads of the project that the words name, in the order they first come. */
        val names: List<NamedThread> = emptyList(),
        /** Set in the first message of a thread that began as a suggestion. */
        val suggestion: StartedSuggestion? = null,
        /** True for a message that joined a running turn. Older histories omit this mark. */
        val continuesTurn: Boolean = false,
        /** What the turn was started with, or null when that is not known. */
        val turn: TurnModel? = null,
    ) : ItemContent

    data class Notice(
        val text: String,
        /** Whether a turn that the agent began by itself starts here. */
        val startsTurn: Boolean = false,
        /** What the coordinator changed in the rules of its mission, which the text only names. */
        val rules: RulesChange? = null,
        val cacheCleanup: String? = null,
    ) : ItemContent

    data class Page(
        val page: String,
        val title: String,
        val size: Int,
        val removed: Boolean,
        /** Null from a server that keeps only the newest version. */
        val version: Long? = null,
        /** The newest and those right before it. */
        val versions: Int? = null,
    ) : ItemContent

    /** A build of the [app] that the agent offers, with what there is to try in it. */
    data class Build(
        val build: String,
        val name: String,
        val about: String,
        val platform: DevicePlatform,
        /** Its name in its system, such as `com.example.app`. */
        val app: String,
        /** In bytes. */
        val size: Long,
        val state: BuildState,
    ) : ItemContent

    /** What the agent built, for the person to look at, and what it recommends. */
    data class Proof(
        val proof: String,
        val title: String,
        val advice: String,
        val shows: ProofShows,
        val state: ProofState,
    ) : ItemContent

    /**
     * What the coordinator of a mission did with [threads]. [act] is an open word, such as
     * `started`, `sent` or `suggested`.
     */
    data class Threads(val act: String, val threads: List<ThreadMention>) : ItemContent

    data class Agent(
        val author: String,
        val model: String?,
        val text: String,
        val streaming: Boolean,
    ) : ItemContent

    data class Thinking(val text: String, val streaming: Boolean) : ItemContent

    /** [leftOut] counts the earlier entries the handover to [to] leaves out. */
    data class SessionMove(
        val direction: MoveDirection,
        val computer: NamedComputer,
        val session: String,
        val code: Boolean,
    ) : ItemContent

    data class AgentSwitch(val from: SwitchedAgent, val to: SwitchedAgent, val leftOut: Long) :
        ItemContent

    /**
     * [duration] is how long it ran, once it ended. [waited] is how long it waited for answers so
     * far, while it runs. Both are in milliseconds.
     */
    data class ToolRun(
        val tool: Tool,
        val status: ToolStatus,
        val duration: Long?,
        val waited: Long = 0,
    ) : ItemContent

    data class Compaction(
        val trigger: CompactionTrigger,
        val status: CompactionStatus,
        val tokensBefore: Long?,
        val tokensAfter: Long?,
        val error: String?,
    ) : ItemContent

    /**
     * An agent that the session's agent started for a part of the work. [error] is set exactly when
     * it failed. [depth] counts how many agents stand above it, and is null when the agent does not
     * say. [on] is null for one that works on the same computer. For another one [name] is its
     * title and [description] is its agent.
     */
    data class Subagent(
        val name: String?,
        val description: String,
        val status: SubagentStatus,
        val progress: SubagentProgress?,
        val result: String?,
        val resultCut: Boolean,
        val error: String?,
        /** In milliseconds. */
        val duration: Long?,
        val depth: Int?,
        val on: SubagentPlace? = null,
        val child: String? = null,
        val task: String? = null,
        val model: String? = null,
        val steps: List<SubagentStep>? = null,
        val stepsCut: Boolean = false,
        val awaited: Boolean = false,
    ) : ItemContent

    data class TurnEnd(
        val outcome: TurnOutcome,
        val error: String?,
        val signedOut: SignedOut? = null,
        /** Whether it failed because its project is not trusted. */
        val untrusted: Boolean = false,
        val limit: UsageLimit? = null,
        /** Why it failed, in one plain sentence. */
        val why: String? = null,
        /** Null when the person stopped it, and for a word of a later server. */
        val stoppedBy: StoppedBy? = null,
    ) : ItemContent

    /** What stopped a turn when the person did not. */
    enum class StoppedBy(val wire: String) {
        /** Its project was paused. */
        PAUSE("pause"),
        /** The person restarted the coordinator. */
        RESTART("restart"),
    }

    /** A usage limit that stopped a turn. [resetsAt] is null while the agent did not say it. */
    data class UsageLimit(val resetsAt: Long?)

    /**
     * A turn that failed because no one is signed in to the agent, with the agent's own [words].
     */
    data class SignedOut(val words: String?)

    data class Request(
        val request: String,
        val details: RequestDetails,
        val outcome: RequestOutcome,
        val choice: ChosenApproval?,
        val answers: List<QuestionAnswer>?,
        val trusted: Boolean?,
        val instead: String? = null,
        val background: Boolean? = null,
        /** Null on a question that the person answered or dismissed. */
        val answeredBy: AnsweredBy? = null,
    ) : ItemContent
}

enum class CompactionTrigger {
    MANUAL,
    AUTO,
}

enum class CompactionStatus {
    RUNNING,
    DONE,
    FAILED,
    CANCELLED,
}

enum class SubagentStatus {
    RUNNING,
    DONE,
    FAILED,
    STOPPED,
}

/** The computer, with its [name], where a subagent works, and its session there. */
data class SubagentPlace(val computer: String, val name: String, val session: String)

data class SubagentStep(val label: String, val status: SubagentStatus)

data class SubagentProgress(
    val tokens: Long,
    val toolUses: Long,
    val lastTool: String?,
    val summary: String?,
)

enum class TurnOutcome {
    STOPPED,
    INTERRUPTED,
    FAILED,
}

enum class ToolStatus {
    RUNNING,
    DONE,
    FAILED,
    DECLINED,
    CANCELLED,
}

enum class ChangeKind {
    ADDED,
    MODIFIED,
    DELETED,
    RENAMED,
}

enum class LineKind {
    CONTEXT,
    ADDED,
    REMOVED,
}

data class DiffLine(val kind: LineKind, val text: String)

data class Hunk(val oldStart: Long, val newStart: Long, val lines: List<DiffLine>)

data class FileChange(
    val change: ChangeKind,
    val path: String,
    val oldPath: String?,
    val binary: Boolean,
    val hunks: List<Hunk>?,
    val linesOmitted: Long,
)

data class Lines(val first: Long, val last: Long)

data class ToolOutput(val output: String?, val outputTruncated: Boolean)

sealed interface Tool {
    data class Command(val command: String, val output: ToolOutput, val exitCode: Long?) : Tool

    data class Edit(val changes: List<FileChange>, val changesOmitted: Long) : Tool, ApprovalSubject

    data class Read(val path: String, val lines: Lines?) : Tool

    data class Search(
        val query: String,
        val path: String?,
        val results: Long?,
        val output: ToolOutput,
    ) : Tool

    data class Fetch(val url: String, val output: ToolOutput) : Tool

    data class Other(
        val name: String,
        val summary: String?,
        val input: String?,
        val output: ToolOutput,
        val app: String? = null,
    ) : Tool
}

internal fun <T> Fields.list(
    key: String,
    min: Int = 0,
    max: Int = Int.MAX_VALUE,
    read: (Fields) -> T,
): List<T> {
    val values = array(key)
    if (values.size !in min..max) invalid(at(key), "unexpected number of entries")
    return buildList(values.size) {
        values.forEachIndexed { i, v ->
            val path = "${at(key)}[$i]"
            add(read(Fields(readObject(v, path), path)))
        }
    }
}

/** Like [list], but an element that cannot be read is left out. */
internal fun <T> Fields.listKept(key: String, max: Int, read: (Fields) -> T): List<T> {
    val values = array(key)
    if (values.size > max) invalid(at(key), "unexpected number of entries")
    return values.mapIndexedNotNull { i, v ->
        val path = "${at(key)}[$i]"
        try {
            read(Fields(readObject(v, path), path))
        } catch (_: JsonReadException) {
            null
        }
    }
}

internal fun <T> Fields.orNull(key: String, read: (JsonElement, String) -> T): T? =
    required(key).takeUnless { it is JsonNull }?.let { read(it, at(key)) }

internal fun Fields.presentIf(key: String, expected: Boolean) {
    if ((key in json) != expected) invalid(at(key), if (expected) "required" else "unexpected")
}

internal inline fun <reified E : Enum<E>> Fields.enum(key: String): E {
    val raw = string(key)
    return enumValues<E>().firstOrNull { it.name.lowercase() == raw }
        ?: invalid(at(key), "unknown value")
}

internal fun readChange(f: Fields): FileChange {
    val kind = f.enum<ChangeKind>("change")
    val binary = f.boolean("binary")
    f.presentIf("oldPath", kind == ChangeKind.RENAMED)
    f.presentIf("hunks", !binary)
    val hunks =
        if (binary) null
        else
            f.list("hunks") { h ->
                Hunk(
                    h.count("oldStart"),
                    h.count("newStart"),
                    h.list("lines") { DiffLine(it.enum("kind"), it.string("text")) },
                )
            }
    return FileChange(
        kind,
        f.string("path"),
        f.optional("oldPath", ::readString),
        binary,
        hunks,
        f.count("linesOmitted"),
    )
}

internal fun readEdit(f: Fields) =
    Tool.Edit(f.list("changes", min = 1, read = ::readChange), f.count("changesOmitted"))

private fun readTool(f: Fields): Tool {
    fun output() = ToolOutput(f.orNull("output", ::readString), f.boolean("outputTruncated"))
    return when (f.string("kind")) {
        "command" ->
            Tool.Command(f.string("command"), output(), f.orNull("exitCode", ::readInteger))
        "edit" -> readEdit(f)
        "read" ->
            Tool.Read(
                f.string("path"),
                f.orNull("lines") { v, p ->
                    val lines = Fields(readObject(v, p), p)
                    Lines(lines.count("first"), lines.count("last"))
                },
            )
        "search" ->
            Tool.Search(
                f.string("query"),
                f.orNull("path", ::readString),
                f.orNull("results", ::readCount),
                output(),
            )
        "fetch" -> Tool.Fetch(f.string("url"), output())
        "other" ->
            Tool.Other(
                f.string("name"),
                f.orNull("summary", ::readString),
                f.orNull("input", ::readString),
                output(),
                (f.json["app"] as? JsonPrimitive)
                    ?.takeIf { it.isString }
                    ?.content
                    ?.takeIf(mcpAppId::matches),
            )
        else -> invalid(f.at("kind"), "unknown tool")
    }
}

private fun readSubagentPlace(value: JsonElement, path: String): SubagentPlace? =
    try {
        val place = Fields(readObject(value, path), path)
        SubagentPlace(
            place.matching("computer", serverId),
            place.text("name", ProtocolLimits.MAX_MACHINE_NAME_LENGTH),
            place.text("session", MAX_AWAY_SESSION_LENGTH),
        )
    } catch (_: JsonReadException) {
        null
    }

private fun readSubagent(f: Fields): ItemContent.Subagent {
    fun words(from: Fields, key: String, max: Int): String {
        val text = from.string(key)
        if (text.codePointCount(0, text.length) > max)
            invalid(from.at(key), "expected at most $max characters")
        return text
    }
    fun flag(key: String) =
        f.optional(key) { _, path ->
            f.boolean(key).also { if (!it) invalid(path, "expected true") }
        } ?: false
    val status = f.enum<SubagentStatus>("status")
    val result =
        f.orNull("result") { _, _ -> words(f, "result", ProtocolLimits.MAX_SUBAGENT_RESULT_LENGTH) }
    val duration = f.orNull("duration", ::readCount)
    val cut = f.boolean("resultCut")
    f.presentIf("error", status == SubagentStatus.FAILED)
    if (status == SubagentStatus.RUNNING && (result != null || duration != null))
        invalid(f.at("status"), "a running subagent has no end")
    if (cut && result == null) invalid(f.at("resultCut"), "expected a result")
    return ItemContent.Subagent(
        name =
            f.orNull("name") { value, path ->
                readText(value, path, ProtocolLimits.MAX_SUBAGENT_NAME_LENGTH)
            },
        description = words(f, "description", ProtocolLimits.MAX_SUBAGENT_DESCRIPTION_LENGTH),
        status = status,
        progress =
            f.orNull("progress") { _, _ ->
                val progress = f.fields("progress")
                SubagentProgress(
                    progress.count("tokens"),
                    progress.count("toolUses"),
                    progress.orNull("lastTool") { _, _ ->
                        words(progress, "lastTool", ProtocolLimits.MAX_SUBAGENT_TOOL_LENGTH)
                    },
                    progress.orNull("summary") { _, _ ->
                        words(progress, "summary", ProtocolLimits.MAX_SUBAGENT_SUMMARY_LENGTH)
                    },
                )
            },
        result = result,
        resultCut = cut,
        error =
            f.optional("error") { _, _ ->
                words(f, "error", ProtocolLimits.MAX_SUBAGENT_ERROR_LENGTH)
            },
        duration = duration,
        depth =
            f.orNull("depth") { value, path ->
                val depth = readCount(value, path)
                if (depth !in 1..ProtocolLimits.MAX_SUBAGENT_DEPTH)
                    invalid(path, "expected 1 to ${ProtocolLimits.MAX_SUBAGENT_DEPTH}")
                depth.toInt()
            },
        task =
            f.optional("task") { _, _ ->
                words(f, "task", ProtocolLimits.MAX_SUBAGENT_TASK_LENGTH)
            },
        model =
            f.optional("model") { _, _ -> f.text("model", ProtocolLimits.MAX_MODEL_NAME_LENGTH) },
        steps =
            f.optional("steps") { _, _ ->
                f.list("steps", max = ProtocolLimits.MAX_SUBAGENT_STEPS) {
                    SubagentStep(
                        it.text("label", ProtocolLimits.MAX_SUBAGENT_TOOL_LENGTH),
                        it.enum("status"),
                    )
                }
            },
        stepsCut = flag("stepsCut"),
        awaited = flag("awaited"),
        on = f.optional("on", ::readSubagentPlace),
        child =
            f.optional("child") { _, _ -> f.text("child", ProtocolLimits.MAX_ENTITY_ID_LENGTH) },
    )
}

private fun Fields.turnModel(): TurnModel? =
    try {
        nullable("turn") { value, path ->
            val turn = Fields(readObject(value, path), path)
            TurnModel(turn.orNull("model", ::readString), turn.orNull("effort", ::readString))
        }
    } catch (_: JsonReadException) {
        null
    }

private fun readContent(kind: String, f: Fields): ItemContent =
    when (kind) {
        "user" ->
            ItemContent.User(
                f.string("text"),
                f.attachments(),
                f.optional("automatic") { _, _ ->
                    f.one("automatic", "limit-reset", "schedule", "job-ended", "watch")
                },
                f.optional("automaticId") { value, _ ->
                    val pattern = Regex("[A-Za-z0-9_-]{1,64}")
                    if (f.json["automatic"] == JsonPrimitive("watch"))
                        (value as? JsonPrimitive)
                            ?.takeIf { it.isString }
                            ?.content
                            ?.takeIf(pattern::matches)
                    else f.match("automaticId", pattern)
                },
                f.optional("from") { _, _ ->
                    f.fields("from").text("session", ProtocolLimits.MAX_ENTITY_ID_LENGTH)
                },
                f.optional("news", ::readMissionNews),
                if ("quotes" !in f.json) emptyList()
                else
                    f.list("quotes", max = 64) {
                        QuoteLink(
                            it.text("item", ProtocolLimits.MAX_ITEM_ID_LENGTH),
                            it.count("seq"),
                            it.count("start").toInt(),
                            it.count("end").toInt(),
                        )
                    },
                f.optional("forwarded") { _, _ ->
                    val forwarded = f.fields("forwarded")
                    Forwarded(
                        forwarded.optional("note") { _, _ ->
                            forwarded.text("note", MAX_FORWARDED_NOTE)
                        }
                    )
                },
                "turn" in f.json,
                f.optional("names") { _, _ ->
                        f.list("names", min = 1, max = MAX_NAMED_THREADS) {
                            NamedThread(
                                readMissionId(it.required("id"), it.at("id")),
                                it.text("name", MAX_THREAD_NAME),
                            )
                        }
                    }
                    .orEmpty(),
                f.optional("suggestion") { _, _ ->
                    StartedSuggestion(
                        f.fields("suggestion").optional("changed", ::readBoolean) ?: false
                    )
                },
                f.optional("continuesTurn", ::readBoolean) ?: false,
                f.turnModel(),
            )
        "notice" ->
            ItemContent.Notice(
                f.text("text", ProtocolLimits.MAX_NOTICE_LENGTH),
                f.optional("startsTurn") { _, _ -> f.boolean("startsTurn") } ?: false,
                f.optional("rules") { _, _ -> readRulesChange(f.fields("rules")) },
                f.optional("cacheCleanup") { _, _ ->
                    f.text("cacheCleanup", ProtocolLimits.MAX_ENTITY_ID_LENGTH)
                },
            )
        "page" -> readPageItem(f, "page")
        "build" -> readBuildItem(f)
        "proof" -> readProofItem(f)
        "threads" -> ItemContent.Threads(f.match("act", Regex("[a-z-]{1,32}")), f.threadMentions())
        "agent" ->
            ItemContent.Agent(
                f.string("author"),
                (f.json["model"] as? JsonPrimitive)?.takeIf { it.isString }?.content,
                f.string("text"),
                f.boolean("streaming"),
            )
        "thinking" -> ItemContent.Thinking(f.string("text"), f.boolean("streaming"))
        SESSION_MOVE ->
            ItemContent.SessionMove(
                f.enum("direction"),
                f.namedComputer(),
                f.text("session", ProtocolLimits.MAX_ENTITY_ID_LENGTH),
                f.boolean("code"),
            )
        "agent-switch" ->
            ItemContent.AgentSwitch(
                readSwitched(f.fields("from")),
                readSwitched(f.fields("to")),
                f.count("leftOut"),
            )
        "tool" ->
            ItemContent.ToolRun(
                readTool(f.fields("tool")),
                f.enum("status"),
                f.orNull("duration", ::readCount),
                f.optional("waited", ::readCount) ?: 0,
            )
        "compaction" -> {
            val status = f.enum<CompactionStatus>("status")
            f.presentIf("error", status == CompactionStatus.FAILED)
            ItemContent.Compaction(
                f.enum("trigger"),
                status,
                f.orNull("tokensBefore", ::readCount),
                f.orNull("tokensAfter", ::readCount),
                f.optional("error") { v, path ->
                    readText(v, path, ProtocolLimits.MAX_COMPACTION_ERROR_LENGTH)
                },
            )
        }
        "subagent" -> readSubagent(f)
        "turn-end" -> {
            val outcome = f.enum<TurnOutcome>("outcome")
            f.presentIf("error", outcome == TurnOutcome.FAILED)
            ItemContent.TurnEnd(
                outcome,
                f.optional("error", ::readString),
                f.optional("signedOut") { _, path ->
                    if (outcome != TurnOutcome.FAILED) invalid(path, "expected a failed turn end")
                    ItemContent.SignedOut(f.fields("signedOut").orNull("words", ::readString))
                },
                f.optional("untrusted") { _, path ->
                    if (outcome != TurnOutcome.FAILED) invalid(path, "expected a failed turn end")
                    f.boolean("untrusted")
                } ?: false,
                f.optional("limit") { _, path ->
                    if (outcome != TurnOutcome.FAILED) invalid(path, "expected a failed turn end")
                    ItemContent.UsageLimit(f.fields("limit").orNull("resetsAt", ::readCount))
                },
                f.optional("why") { value, path ->
                    if (outcome != TurnOutcome.FAILED) invalid(path, "expected a failed turn end")
                    readString(value, path)
                },
                f.optional("stoppedBy") { value, path ->
                    if (outcome != TurnOutcome.STOPPED) invalid(path, "expected a stopped turn end")
                    val word = readString(value, path)
                    ItemContent.StoppedBy.entries.find { it.wire == word }
                },
            )
        }
        "request" -> readRequestItem(f)
        else -> ItemContent.Unknown
    }

internal fun readItem(f: Fields): TimelineItem {
    val id = f.text("id", ProtocolLimits.MAX_ITEM_ID_LENGTH)
    val seq = f.count("seq")
    val rev = f.count("rev")
    val time = f.count("time")
    val kind = f.string("kind")
    val content =
        try {
            readContent(kind, f)
        } catch (_: JsonReadException) {
            ItemContent.Unknown
        }
    return TimelineItem(
        id,
        seq,
        rev,
        time,
        content,
        f.json.compactBytes().size,
    )
}

data class TimelinePage(val items: List<TimelineItem>, val older: Boolean)

data class TimelineSubscription(
    val epoch: String,
    val seq: Long,
    val reset: Boolean,
    val items: List<TimelineItem>,
    val older: Boolean,
)

data class TimelineChange(
    val session: String,
    val epoch: String,
    val previous: Long,
    val seq: Long,
    val items: List<TimelineItem>,
    val grown: List<GrownItem> = emptyList(),
)

fun readTimelineChange(data: JsonObject): TimelineChange {
    val f = Fields(data, "data")
    val previous = f.count("previous")
    val seq = f.count("seq")
    if (seq <= previous) invalid(f.at("seq"), "expected seq to be above previous")
    return TimelineChange(
        f.text("session", ProtocolLimits.MAX_ENTITY_ID_LENGTH),
        f.text("epoch", ProtocolLimits.MAX_EPOCH_LENGTH),
        previous,
        seq,
        f.list("items", read = ::readItem),
        if ("grown" in f.json) f.list("grown", read = ::readGrownItem) else emptyList(),
    )
}

data class SwitchedAgent(val id: String, val name: String)

private fun readSwitched(f: Fields) =
    SwitchedAgent(
        f.text("id", ProtocolLimits.MAX_AGENT_ID_LENGTH).also {
            if (!agentId.matches(it)) invalid(f.at("id"), "invalid agent id")
        },
        f.string("name").also {
            if (it.codePointCount(0, it.length) > ProtocolLimits.MAX_AGENT_TEXT_LENGTH)
                invalid(f.at("name"), "agent text too long")
        },
    )
