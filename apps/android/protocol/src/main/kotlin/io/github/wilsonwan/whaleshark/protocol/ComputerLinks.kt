package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/** The two switches that each computer keeps for itself. */
enum class LinkSwitch(internal val field: String) {
    /** The agents of the computer may use others. */
    USES("uses"),
    /** The computer takes work from others. */
    TAKES("takes"),
}

/** A computer that the agents of another may use. [state] is an open word. */
data class LinkedTo(
    val computer: String,
    val name: String,
    val key: String,
    val state: String,
    val message: String?,
) {
    companion object {
        /** Nobody tried to reach it yet, also because no app told the way there. */
        const val NEW = "new"
        const val OPEN = "open"
        const val UNREACHABLE = "unreachable"
        const val OTHER_KEY = "other-key"
    }
}

/** A computer whose agents may use another. [lastAt] is in milliseconds since the epoch. */
data class LinkedFrom(
    val computer: String,
    val name: String,
    val key: String,
    val lastAt: Long?,
)

enum class ShareTurn(val wire: String) {
    PREFER("prefer"),
    NORMAL("normal"),
    LESS("less"),
    NEVER("never"),
}

data class AgentsAtOnce(val bySize: Int, val chosen: Int? = null)

sealed interface WorkSetting {
    data class Most(val mode: PermissionMode?) : WorkSetting

    data class Shares(val on: Boolean) : WorkSetting

    data class Turn(val turn: ShareTurn) : WorkSetting

    data class AtOnce(val count: Int?) : WorkSetting
}

sealed interface WorkChoice {
    data class Chosen(val computer: String) : WorkChoice

    data class Waiting(val place: Int) : WorkChoice

    data class None(val message: String) : WorkChoice
}

/** What a computer says of its own links. Someone who took it over can make it say anything. */
data class ComputerLinkState(
    val hub: String?,
    val uses: Boolean,
    val takes: Boolean,
    /** Why the computer can take no work, for a person. */
    val closed: String?,
    val to: List<LinkedTo>,
    val from: List<LinkedFrom>,
    /** The computers that a person keeps apart from this one until a person allows them again. */
    val out: Set<String>,
    val problem: String?,
    val shares: Boolean? = null,
    val turn: ShareTurn? = null,
    val atOnce: AgentsAtOnce? = null,
    val most: PermissionMode? = null,
) {
    val offersSharing
        get() = shares != null && turn != null && atOnce != null

    fun has(switch: LinkSwitch) =
        when (switch) {
            LinkSwitch.USES -> uses
            LinkSwitch.TAKES -> takes
        }
}

sealed interface LinkAdmission {
    /** [addresses] is empty when only the hub leads there. */
    data class Admitted(val user: String, val addresses: List<ListedAddress>) : LinkAdmission

    /** With [waitMs] the reason passes by itself, and the app asks again after that time. */
    data class Failed(val message: String, val command: String?, val waitMs: Long?) : LinkAdmission
}

/** The part of a server that lets agents of one computer start work on another. */
object ComputerLinks {
    const val FEATURE = "computer-links"
    const val CHANGED = "computerLinks.changed"
    private const val MAX_COMPUTERS = 32
    private const val MAX_CLOSED_LENGTH = 300
    private const val MAX_MESSAGE_LENGTH = 1000
    private const val MAX_COMMAND_LENGTH = 500
    private const val MAX_ADDRESSES = 8
    private val waits = 1000L..600_000L
    private val key = Regex("[A-Za-z0-9+/]{43}=")
    private val word = Regex("[a-z-]{1,32}")

    private fun Fields.message(key: String, max: Int = MAX_MESSAGE_LENGTH) =
        if (key in json) text(key, max) else null

    private fun Fields.computer() = matching("computer", serverId)

    private fun Fields.name() = plainName("name", Limits.MAX_MACHINE_NAME_LENGTH)

    private fun readTo(f: Fields) =
        LinkedTo(
            f.computer(),
            f.name(),
            f.matching("key", key),
            f.matching("state", word),
            f.message("message"),
        )

    private fun readFrom(f: Fields) =
        LinkedFrom(
            f.computer(),
            f.name(),
            f.matching("key", key),
            if (f.required("lastAt") is JsonNull) null else f.count("lastAt"),
        )

    private fun Fields.out(): Set<String> {
        val ids = array("out")
        if (ids.size > MAX_COMPUTERS) invalid(at("out"), "unexpected number of entries")
        return ids.mapTo(LinkedHashSet()) { id ->
            readString(id, at("out")).also {
                if (!serverId.matches(it)) invalid(at("out"), "expected ids")
            }
        }
    }

    val agentRange = 1..100
    const val MAX_CANDIDATES = MAX_COMPUTERS + 1

    private fun Fields.amount(key: String, range: IntRange = agentRange): Int {
        val value = count(key)
        if (value !in range.first.toLong()..range.last.toLong()) invalid(at(key), "outside $range")
        return value.toInt()
    }

    private fun readState(f: Fields) =
        ComputerLinkState(
            if (f.required("hub") is JsonNull) null else f.matching("hub", serverId),
            f.boolean("uses"),
            f.boolean("takes"),
            if ("closed" in f.json) f.plainName("closed", MAX_CLOSED_LENGTH) else null,
            f.list("to", max = MAX_COMPUTERS, read = ::readTo),
            f.list("from", max = MAX_COMPUTERS, read = ::readFrom),
            f.out(),
            f.message("problem"),
            if ("shares" in f.json) f.boolean("shares") else null,
            f.optional("turn") { value, _ ->
                ShareTurn.entries.find { JsonPrimitive(it.wire) == value } ?: ShareTurn.NORMAL
            },
            f.optional("atOnce") { _, _ ->
                val limits = f.fields("atOnce")
                AgentsAtOnce(
                    limits.amount("bySize"),
                    if ("chosen" in limits.json) limits.amount("chosen") else null,
                )
            },
            f.optional("most") { value, path ->
                PermissionMode.entries.find { JsonPrimitive(it.wire) == value }
                    ?: invalid(path, "unexpected permission mode")
            },
        )

    /** Gives the state, and starts [CHANGED] for each later change. */
    fun subscribe() =
        SessionCall(SessionMethod("computerLinks.subscribe", ::readState), JsonObject(emptyMap()))

    /** The state in a [CHANGED] event, or null when it cannot be read. */
    fun changed(event: Event): ComputerLinkState? =
        try {
            readState(Fields(event.data, ""))
        } catch (_: JsonReadException) {
            null
        }

    private fun change(method: String, params: JsonObjectBuilder.() -> Unit) =
        SessionCall(SessionMethod(method) { Unit }, buildJsonObject(params))

    /** Switching one off ends its links at once, whatever the [hub] is there. */
    fun switch(hub: String, switch: LinkSwitch, on: Boolean) =
        change("computerLinks.switch") {
            put("hub", hub)
            put(switch.field, on)
        }

    fun switch(hub: String, setting: WorkSetting) =
        change("computerLinks.switch") {
            put("hub", hub)
            when (setting) {
                is WorkSetting.Most -> put("most", JsonPrimitive(setting.mode?.wire))
                is WorkSetting.Shares -> put("shares", setting.on)
                is WorkSetting.Turn -> put("turn", setting.turn.wire)
                is WorkSetting.AtOnce -> {
                    require(setting.count == null || setting.count in agentRange)
                    put("atOnce", JsonPrimitive(setting.count))
                }
            }
        }

    private val choose =
        SessionMethod<WorkChoice>("computerLinks.choose") { f ->
            when (f.string("state")) {
                "chosen" -> WorkChoice.Chosen(f.computer())
                "waiting" -> WorkChoice.Waiting(f.amount("place", 1..1000))
                "none" -> WorkChoice.None(f.text("message", 2000))
                else -> invalid(f.at("state"), "unexpected state")
            }
        }

    fun choose(
        hub: String,
        ticket: String,
        project: String,
        agent: String,
        among: List<String>,
    ): SessionCall<WorkChoice> {
        require(serverId.matches(hub) && Regex("[A-Za-z0-9-]{8,64}").matches(ticket))
        require(agentId.matches(agent) && agent.length <= Limits.MAX_AGENT_ID_LENGTH)
        require(
            among.size in 1..MAX_CANDIDATES &&
                among.all(serverId::matches) &&
                among.distinct() == among
        )
        return SessionCall(
            choose,
            buildJsonObject {
                put("hub", hub)
                put("ticket", ticket)
                put("project", entityId(project))
                put("agent", agent)
                put("among", JsonArray(among.map { JsonPrimitive(it) }))
            },
        )
    }

    /** Asks the computer whose agents ask for the public half of its key for [computer]. */
    fun key(hub: String, computer: String) =
        SessionCall(
            SessionMethod("computerLinks.key") { it.matching("key", key) },
            buildJsonObject {
                put("hub", hub)
                put("computer", computer)
            },
        )

    private val admit =
        SessionMethod("computerLinks.admit") { f ->
            when (f.string("state")) {
                "admitted" -> LinkAdmission.Admitted(f.user("user"), f.addresses("addresses"))
                "failed" ->
                    LinkAdmission.Failed(
                        f.text("message", MAX_MESSAGE_LENGTH),
                        f.message("command", MAX_COMMAND_LENGTH),
                        if ("waitMs" in f.json)
                            f.count("waitMs").also {
                                if (it !in waits) invalid(f.at("waitMs"), "unexpected time")
                            }
                        else null,
                    )
                else -> invalid(f.at("state"), "unexpected state")
            }
        }

    /** Asks the computer that takes work to let [computer] in with its [key]. */
    fun admit(hub: String, computer: NamedComputer, key: String) =
        SessionCall(
            admit,
            buildJsonObject {
                put("hub", hub)
                put("computer", computer.computer)
                put("name", computer.name)
                put("key", key)
            },
        )

    /**
     * Tells a computer the way to one that let it in. [hostKeys] are only those that this device
     * verified itself. Without [addresses] only the hub leads there.
     */
    fun join(
        hub: String,
        computer: NamedComputer,
        user: String,
        addresses: List<ListedAddress>,
        hostKeys: List<ListedKey>,
    ): SessionCall<Unit> {
        require(addresses.size <= MAX_ADDRESSES && hostKeys.size in 1..MAX_LISTED_KEYS)
        return change("computerLinks.join") {
            put("hub", hub)
            put("computer", computer.computer)
            put("name", computer.name)
            put("user", user)
            putJsonArray("addresses") {
                for (one in addresses) addJsonObject {
                    put("address", one.address)
                    put("port", one.port)
                }
            }
            put("hostKeys", JsonArray(hostKeys.map(ListedKey::json)))
        }
    }

    /**
     * Ends the links with [computer] in both directions. With [out] no app links the two again
     * before a person switches that computer on, which [allow] says.
     */
    fun end(computer: String, out: Boolean = false) =
        change("computerLinks.end") {
            put("computer", computer)
            if (out) put("out", true)
        }

    fun allow(computer: String) = change("computerLinks.allow") { put("computer", computer) }
}
