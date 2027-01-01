package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

const val SESSION_MOVE_SETTINGS = "session-move-settings"
const val SESSION_MOVE_PROPOSALS = "session-move-proposals"
const val SESSION_MOVE_HISTORY = "session-move-history"
const val SESSION_MOVE = "session-move"
const val MAX_SESSION_MOVE_BYTES = 1_000_000_000L
const val SESSION_MOVE_TICKET_MS = 600_000L
const val MAX_SESSION_MOVES = 2

private val ticketForm = Regex("[0-9a-f]{64}")

private val proposalForm =
    Regex(
        "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}"
    )

data class MoveProposal(
    val id: String,
    val reason: String,
    val computer: String?,
    val state: String,
)

internal fun readMoveProposal(f: Fields): MoveProposal {
    val computer = if ("computer" in f.json) f.matching("computer", serverId) else null
    val state = f.string("state")
    if (state != "offered" && (state != "accepted" || computer == null))
        invalid(f.path, "invalid proposal state")
    val reason = f.text("reason", 500).trim()
    if (reason.isEmpty()) invalid(f.path, "empty reason")
    return MoveProposal(f.matching("id", proposalForm), reason, computer, state)
}

enum class MoveDirection {
    TO,
    FROM,
}

enum class MoveStep {
    PACKING,
    SENDING,
    UNPACKING,
}

enum class MoveReason {
    TURN,
    SUBAGENT_RUNNING,
    QUESTION,
    CHANGING,
    SUBAGENT,
    MISSION,
    AWAY,
    GUEST,
    BUSY,
    AGENT,
    PROJECT,
    LINK,
    SPACE,
    TICKET,
    SIZE,
    STOPPED,
    FAILED,
}

sealed interface SessionMove {
    val computer: NamedComputer

    data class Progress(
        override val computer: NamedComputer,
        val step: MoveStep,
        val bytes: Long,
        val total: Long,
    ) : SessionMove

    data class Unknown(override val computer: NamedComputer) : SessionMove

    data class Failed(
        override val computer: NamedComputer,
        val reason: MoveReason,
        val message: String,
        val bytes: Long?,
    ) : SessionMove

    data class Done(override val computer: NamedComputer, val session: String) : SessionMove
}

private fun Fields.reason(): MoveReason =
    string("reason").let { raw ->
        MoveReason.entries.find { it.name.lowercase().replace('_', '-') == raw }
            ?: invalid(at("reason"), "unknown reason")
    }

internal fun readSessionMove(f: Fields): SessionMove {
    val computer = f.namedComputer()
    return when (f.string("step")) {
        "unknown" -> SessionMove.Unknown(computer)
        "done" -> SessionMove.Done(computer, f.text("session", Limits.MAX_ENTITY_ID_LENGTH))
        "failed" -> {
            val reason = f.reason()
            val bytes =
                if (reason == MoveReason.SIZE) f.count("bytes")
                else f.optional("bytes", ::readCount)
            SessionMove.Failed(computer, reason, f.text("message", 1000), bytes)
        }
        else -> {
            val bytes = f.count("bytes")
            val total = f.count("total")
            if (bytes > total || total > MAX_SESSION_MOVE_BYTES) invalid(f.path, "invalid progress")
            SessionMove.Progress(computer, f.enum("step"), bytes, total)
        }
    }
}

data class MoveChoice(
    val agent: String,
    val model: String?,
    val thinkingLevel: String?,
    val mode: PermissionMode,
    val fast: Boolean = false,
    val ultracode: Boolean = false,
)

data class MoveRepository(
    val commits: Long,
    val changed: Long,
    val untracked: Long,
    val bytes: Long,
    val ignored: Long?,
    val problem: String?,
)

data class MoveStays(
    val terminals: Long,
    val previews: Long,
    val background: Long,
    val sideChats: Long,
    val guestLinks: Long,
    val automations: Long,
    val branches: Long? = null,
)

sealed interface MoveInspection

sealed interface MoveOffer

data class MoveRefused(val reason: MoveReason, val message: String) : MoveInspection, MoveOffer

data class MoveChild(val id: String, val choice: MoveChoice)

private fun Fields.children() =
    if ("children" in json)
        list("children", max = 2000) {
            MoveChild(it.text("id", Limits.MAX_ENTITY_ID_LENGTH), readChoice(it))
        }
    else emptyList()

data class MovePreview(
    val bytes: Long,
    val repository: MoveRepository?,
    val stays: MoveStays,
    val children: List<MoveChild> = emptyList(),
    val fast: Boolean = false,
) : MoveInspection

data class MoveTicket(
    val ticket: String,
    val expires: Long,
    val chosen: MoveChoice,
    val children: List<MoveChild> = emptyList(),
) : MoveOffer

private fun readChoice(f: Fields): MoveChoice {
    val agent = f.matching("agent", agentId, Limits.MAX_AGENT_ID_LENGTH)
    val model = f.orNull("model", ::readModelId)
    val level = f.orNull("thinkingLevel", ::readLevelId)
    if (model == null && level != null) invalid(f.path, "level without model")
    val mode = f.string("mode")
    return MoveChoice(
        agent,
        model,
        level,
        PermissionMode.entries.find { it.wire == mode } ?: invalid(f.at("mode"), "unknown mode"),
        fast = "fast" in f.json && f.boolean("fast"),
        ultracode = "ultracode" in f.json && f.boolean("ultracode"),
    )
}

private fun Fields.refused(reasons: Set<MoveReason>): MoveRefused? {
    if (string("state") == "ready") return null
    if (string("state") != "refused") invalid(at("state"), "unknown state")
    val reason = reason()
    if (reason !in reasons) invalid(at("reason"), "unexpected reason")
    return MoveRefused(reason, text("message", 1000))
}

private fun readInspection(f: Fields): MoveInspection {
    f.refused(
            setOf(
                MoveReason.TURN,
                MoveReason.SUBAGENT_RUNNING,
                MoveReason.QUESTION,
                MoveReason.CHANGING,
                MoveReason.SUBAGENT,
                MoveReason.MISSION,
                MoveReason.AWAY,
                MoveReason.GUEST,
                MoveReason.BUSY,
            )
        )
        ?.let {
            return it
        }
    val repo =
        f.orNull("repository") { _, _ ->
            with(f.fields("repository")) {
                MoveRepository(
                    count("commits"),
                    count("changed"),
                    count("untracked"),
                    count("bytes"),
                    orNull("ignored", ::readCount),
                    optional("problem") { _, _ -> text("problem", 1000) },
                )
            }
        }
    val stays =
        with(f.fields("stays")) {
            MoveStays(
                count("terminals"),
                count("previews"),
                count("background"),
                count("sideChats"),
                count("guestLinks"),
                count("automations"),
                optional("branches", ::readCount),
            )
        }
    return MovePreview(
        f.count("bytes"),
        repo,
        stays,
        f.children(),
        "fast" in f.json && f.boolean("fast"),
    )
}

private fun readOffer(f: Fields): MoveOffer {
    f.refused(
            setOf(
                MoveReason.AGENT,
                MoveReason.PROJECT,
                MoveReason.LINK,
                MoveReason.SPACE,
                MoveReason.BUSY,
            )
        )
        ?.let {
            return it
        }
    return MoveTicket(
        f.matching("ticket", ticketForm),
        f.count("expires"),
        readChoice(f.fields("chosen")),
        f.children(),
    )
}

private fun JsonObjectBuilder.writeChoice(wanted: MoveChoice) {
    require(wanted.agent.length <= Limits.MAX_AGENT_ID_LENGTH && agentId.matches(wanted.agent))
    require(validChoice(wanted.model, wanted.thinkingLevel))
    put("agent", wanted.agent)
    put("mode", wanted.mode.wire)
    put("model", wanted.model)
    put("thinkingLevel", wanted.thinkingLevel)
    if (wanted.fast) put("fast", true)
    if (wanted.ultracode) put("ultracode", true)
}

object SessionMoves {
    private val inspect = SessionMethod("sessions.inspectMove", ::readInspection)
    private val expect = SessionMethod("sessions.expectMove", ::readOffer)
    private val decide = SessionMethod("sessions.decideMove") { Unit }
    private val start = SessionMethod("sessions.startMove") { Unit }
    private val stop = SessionMethod("sessions.stopMove") { Unit }
    private val reclaim = SessionMethod("sessions.reclaimMove") { Unit }

    internal val methods = listOf(inspect, expect, decide, start, stop, reclaim)

    fun inspect(session: String) = call(inspect, session)

    fun stop(session: String) = call(stop, session)

    fun reclaim(session: String) = call(reclaim, session)

    private fun <T> call(method: SessionMethod<T>, session: String) =
        SessionCall(method, buildJsonObject { put("session", entityId(session)) })

    fun decide(session: String, id: String, decision: String, computer: String? = null) =
        SessionCall(
            decide,
            buildJsonObject {
                require(
                    proposalForm.matches(id) &&
                        decision in listOf("accept", "decline", "cancel") &&
                        (decision != "accept" || computer != null)
                )
                put("session", entityId(session))
                put("id", id)
                put("decision", decision)
                if (computer != null) {
                    require(serverId.matches(computer))
                    put("computer", computer)
                }
            },
        )

    fun expect(
        computer: String,
        session: String,
        project: String,
        wanted: MoveChoice,
        code: Boolean,
        bytes: Long,
        children: List<MoveChild> = emptyList(),
        resume: Boolean = false,
    ) =
        SessionCall(
            expect,
            buildJsonObject {
                require(serverId.matches(computer) && bytes in 0..MAX_SESSION_MOVE_BYTES)
                put("computer", computer)
                put("session", entityId(session))
                put("project", entityId(project))
                put("bytes", bytes)
                if (resume) put("resume", true)
                put("code", code)
                putJsonObject("wanted") { writeChoice(wanted) }
                if (children.isNotEmpty())
                    putJsonArray("children") {
                        for (child in children) addJsonObject {
                            put("id", entityId(child.id))
                            writeChoice(child.choice)
                        }
                    }
            },
        )

    fun start(
        session: String,
        computer: String,
        ticket: String,
        code: Boolean,
        compareHistory: Boolean = false,
        proposal: String? = null,
    ) =
        SessionCall(
            start,
            buildJsonObject {
                require(serverId.matches(computer) && ticketForm.matches(ticket))
                put("session", entityId(session))
                put("computer", computer)
                put("ticket", ticket)
                if (proposal != null) {
                    require(proposalForm.matches(proposal))
                    put("proposal", proposal)
                }
                if (compareHistory) put("compareHistory", true)
                put("code", code)
            },
        )
}
