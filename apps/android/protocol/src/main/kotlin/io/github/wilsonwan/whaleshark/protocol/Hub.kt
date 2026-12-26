package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

/** What the hub tells of a session or automation on one of the computers. */
sealed interface HubNotice {
    val id: String
    val subject: NoticeSubject

    /** The words are one visible line each, and null when there are none. */
    data class Standing(
        val notice: SessionNotice,
        val title: String?,
        val project: String?,
        val text: String?,
    ) : HubNotice {
        override val id
            get() = notice.id

        override val subject
            get() = notice.subject
    }

    /** Nothing is left to say. [id] is of the last notice there was. */
    data class Ended(override val id: String, override val subject: NoticeSubject) : HubNotice
}

/** [computer] is the server the hub took it from, and [seq] its place in the hub's order. */
data class KeptHubNotice(val seq: Long, val computer: String, val notice: HubNotice)

data class HubCursor(val epoch: String, val seq: Long)

/** A computer that a person knows by [name]. */
data class NamedComputer(val computer: String, val name: String)

data class HubMember(val computer: String, val name: String, val key: String, val lastAt: Long?)

/** How a computer hands its notices to the hub. [state] is an open word. */
data class HubLink(
    val key: String?,
    val state: String,
    val at: Long?,
    val message: String?,
    val command: String?,
) {
    companion object {
        const val NEW = "new"
        const val REACHED = "reached"
    }
}

/** How devices reach the computers that joined, on the hub itself. */
data class HubReach(
    val on: Boolean,
    /** Those that devices can reach through the hub now. */
    val computers: Set<String>,
)

/** Whether devices reach a computer through its hub. [state] is an open word. */
data class HubReachHere(val on: Boolean, val state: String, val message: String?) {
    companion object {
        const val NEW = "new"
        const val OPEN = "open"
        const val NO_SSH = "no-ssh"
    }
}

data class HubState(
    val hub: String?,
    /** An open word: [STAYS_ON], [SLEEPS] or another one. */
    val stays: String?,
    /** Why no other computer could join this one as its hub, for a person. */
    val closed: String?,
    /** Null while the computer is the hub or knows of none. */
    val link: HubLink?,
    /** Null while the computer is not the hub. */
    val members: List<HubMember>?,
    val problem: String?,
    val removed: List<NamedComputer>,
    /** The MCP servers that others may use, while the computer is a hub that knows of them. */
    val mcp: List<SharedMcp>? = null,
    /** The ids of own MCP servers that ran for others while the computer was the hub. */
    val mcpBefore: List<String> = emptyList(),
    /** Null while the computer is the hub, knows of none, or is too old for MCP servers there. */
    val mcpHere: HubMcpHere? = null,
    /** Null while the computer is not the hub, or is too old for this. */
    val reach: HubReach? = null,
    /** Null while the computer is the hub, knows of none, or is too old for this. */
    val reachHere: HubReachHere? = null,
) {
    companion object {
        const val STAYS_ON = "on"
        const val SLEEPS = "sleeps"
    }
}

sealed interface HubAdmission {
    data class Admitted(val user: String, val addresses: List<ListedAddress>) : HubAdmission

    /** A person took the computer off the hub before. */
    data object Removed : HubAdmission

    /**
     * With [waitMs] the reason passes by itself, and the hub can be asked again after that time.
     */
    data class Failed(val message: String, val command: String?, val waitMs: Long? = null) :
        HubAdmission
}

data class HubNotices(val epoch: String, val seq: Long, val notices: List<KeptHubNotice>)

/** The part of a server that collects the notices of the person's computers for the phones. */
object Hub {
    const val FEATURE = "hub"
    const val DEVICES = "hub-devices"
    /** The feature of a server that leads devices to other computers, or is reached like that. */
    const val REACH = "hub-reach"
    const val CHANGED = "hub.changed"
    const val NOTICES = "hub.notices"
    const val GONE = "hub.gone"
    private const val MAX_TITLE_LENGTH = 200
    private const val MAX_CLOSED_LENGTH = 300
    private const val MAX_MESSAGE_LENGTH = 1000
    private const val MAX_COMMAND_LENGTH = 500
    private const val MAX_ADDRESSES = 8
    private val key = Regex("[A-Za-z0-9+/]{43}=")
    private val word = Regex("[a-z-]{1,32}")

    /** [name] as servers take it for a computer. */
    fun nameOf(name: String) = plainNameOf(name, Limits.MAX_MACHINE_NAME_LENGTH) ?: "Computer"

    fun isComputer(id: String) = serverId.matches(id)

    private fun Fields.optionalText(key: String, max: Int) =
        if (key in json) text(key, max) else null

    private fun Fields.optionalLine(key: String, max: Int) =
        if (key in json) plainName(key, max) else null

    private fun Fields.optionalCount(key: String) = if (key in json) count(key) else null

    private fun readLink(f: Fields) =
        HubLink(
            if ("key" in f.json) f.matching("key", key) else null,
            f.matching("state", word),
            f.optionalCount("at"),
            f.optionalText("message", MAX_MESSAGE_LENGTH),
            f.optionalText("command", MAX_COMMAND_LENGTH),
        )

    private fun readMember(f: Fields): HubMember {
        val (computer, name) = f.namedComputer()
        val lastAt = if (f.required("lastAt") is JsonNull) null else f.count("lastAt")
        return HubMember(computer, name, f.matching("key", key), lastAt)
    }

    private fun readReach(f: Fields) =
        HubReach(
            f.boolean("on"),
            f.ids("computers", serverId).toSet(),
        )

    private fun readReachHere(f: Fields) =
        HubReachHere(
            f.boolean("on"),
            f.matching("state", word),
            f.optionalText("message", MAX_MESSAGE_LENGTH),
        )

    private fun readState(f: Fields) =
        HubState(
            if (f.required("hub") is JsonNull) null else f.matching("hub", serverId),
            if ("stays" in f.json) f.matching("stays", word) else null,
            f.optionalLine("closed", MAX_CLOSED_LENGTH),
            if ("link" in f.json) readLink(f.fields("link")) else null,
            if ("members" in f.json) f.list("members", read = ::readMember) else null,
            f.optionalText("problem", MAX_MESSAGE_LENGTH),
            f.list("removed") { it.namedComputer() },
            if ("mcp" in f.json) f.list("mcp", max = MAX_MCP_SERVERS, read = HubMcp::readShared)
            else null,
            if ("mcpBefore" in f.json) HubMcp.readBefore(f, "mcpBefore") else emptyList(),
            if ("mcpHere" in f.json) HubMcp.readHere(f.fields("mcpHere")) else null,
            if ("reach" in f.json) readReach(f.fields("reach")) else null,
            if ("reachHere" in f.json) readReachHere(f.fields("reachHere")) else null,
        )

    /** Gives the state, and starts [CHANGED] for each later change. */
    fun subscribe() =
        SessionCall(SessionMethod("hub.subscribe", ::readState), JsonObject(emptyMap()))

    /** The state in a [CHANGED] event, or null when it cannot be read. */
    fun changed(event: Event): HubState? = readOrNull { readState(Fields(event.data, "")) }

    /** Asks a computer for the public half of its key for the hub. */
    fun key(hub: String) =
        SessionCall(
            SessionMethod("hub.key") { it.matching("key", key) },
            buildJsonObject { put("hub", hub) },
        )

    private val admit =
        SessionMethod("hub.admit") { f ->
            when (f.string("state")) {
                "admitted" -> HubAdmission.Admitted(f.user("user"), f.addresses("addresses"))
                "removed" -> HubAdmission.Removed
                "failed" ->
                    HubAdmission.Failed(
                        f.text("message", MAX_MESSAGE_LENGTH),
                        f.optionalText("command", MAX_COMMAND_LENGTH),
                        f.optionalCount("waitMs"),
                    )
                else -> invalid(f.at("state"), "unexpected state")
            }
        }

    /** Asks the hub to take notices from [computer]. [again] brings back one that was removed. */
    fun admit(computer: NamedComputer, key: String, again: Boolean) =
        SessionCall(
            admit,
            buildJsonObject {
                put("computer", computer.computer)
                put("name", computer.name)
                put("key", key)
                if (again) put("again", true)
            },
        )

    /**
     * Tells a computer the way to the hub. [hostKeys] are only those that this device verified
     * itself.
     */
    fun join(
        hub: String,
        user: String,
        addresses: List<ListedAddress>,
        hostKeys: List<ListedKey>,
    ): SessionCall<Unit> {
        require(addresses.size in 1..MAX_ADDRESSES && hostKeys.size in 1..MAX_LISTED_KEYS)
        return SessionCall(
            SessionMethod("hub.join") { Unit },
            buildJsonObject {
                put("hub", hub)
                put("user", user)
                putJsonArray("addresses") {
                    for (one in addresses) addJsonObject {
                        put("address", one.address)
                        put("port", one.port)
                    }
                }
                put("hostKeys", JsonArray(hostKeys.map(ListedKey::json)))
            },
        )
    }

    /** Tells the hub to take nothing more from [computer], also when it never joined. */
    fun remove(computer: NamedComputer) =
        SessionCall(
            SessionMethod("hub.remove") { Unit },
            buildJsonObject {
                put("computer", computer.computer)
                put("name", computer.name)
            },
        )

    /**
     * Lets devices reach computers through [hub], or ends that: on the hub for all of them, and on
     * another computer for that one.
     */
    fun reach(hub: String, on: Boolean) =
        SessionCall(
            SessionMethod("hub.reach") { Unit },
            buildJsonObject {
                put("hub", hub)
                put("on", on)
            },
        )

    data class Device(
        val key: String,
        val name: String,
        val device: String,
        val by: String,
        val at: Long,
    )

    data class Affected(val key: String, val name: String, val connected: Boolean)

    data class Receipt(
        val computer: String,
        val on: Boolean?,
        val applied: Long,
        val elsewhere: List<String>,
        val problem: String?,
    )

    data class DeviceList(
        val hub: String,
        val seq: Long,
        val devices: List<Device>,
        val removed: Map<String, Long>,
    )

    data class Devices(
        val enabledFor: String?,
        val affected: List<Affected>,
        val list: DeviceList?,
        val computers: List<Receipt>,
        val problem: String?,
    )

    data class Switched(val done: Boolean, val affected: List<Affected>)

    data class Removal(val seq: Long, val keyElsewhere: Boolean)

    private fun Fields.affected() =
        list("affected") {
            Affected(it.matching("key", key), it.text("name", 64), it.boolean("connected"))
        }

    private fun readDevices(f: Fields) =
        DeviceList(
            f.matching("hub", serverId),
            f.count("seq"),
            f.list("devices", max = 32) {
                Device(
                    it.matching("key", key),
                    it.plainName("name", 64),
                    it.one("device", "phone", "computer"),
                    it.text("by", 12),
                    it.count("at"),
                )
            },
            f.list("removed") { it.matching("key", key) to it.count("seq") }.toMap(),
        )

    fun devices() =
        SessionCall(
            SessionMethod("hub.devices") { f ->
                Devices(
                    if (f.required("enabledFor") is JsonNull) null
                    else f.matching("enabledFor", serverId),
                    f.affected(),
                    if ("list" in f.json) readDevices(f.fields("list")) else null,
                    f.list("computers") {
                        Receipt(
                            it.matching("computer", serverId),
                            if (it.required("on") is JsonNull) null else it.boolean("on"),
                            it.count("applied"),
                            it.ids("elsewhere", key).toList(),
                            it.optionalText("problem", MAX_MESSAGE_LENGTH),
                        )
                    },
                    f.optionalText("problem", MAX_MESSAGE_LENGTH),
                )
            },
            JsonObject(emptyMap()),
        )

    fun switchDevices(hub: String, on: Boolean, keep: List<String>? = null) =
        SessionCall(
            SessionMethod("hub.switchDevices") { Switched(it.boolean("done"), it.affected()) },
            buildJsonObject {
                put("hub", hub)
                put("on", on)
                if (keep != null) put("keep", JsonArray(keep.map { JsonPrimitive(it) }))
            },
        )

    fun approveDevice(key: String, name: String, device: String, by: String) =
        SessionCall(
            SessionMethod("hub.approveDevice") { it.count("seq") },
            buildJsonObject {
                put("key", key)
                put("name", name)
                put("device", device)
                put("by", by)
            },
        )

    fun removeDevice(key: String) =
        SessionCall(
            SessionMethod("hub.removeDevice") {
                Removal(it.count("seq"), it.boolean("keyElsewhere"))
            },
            buildJsonObject { put("key", key) },
        )

    fun deviceComputers() =
        SessionCall(
            SessionMethod("hub.deviceComputers") {
                it.list("computers", read = ListedComputer::read)
            },
            JsonObject(emptyMap()),
        )

    private fun readKept(f: Fields): KeptHubNotice {
        val notice = f.fields("notice")
        return KeptHubNotice(
            f.count("seq"),
            f.matching("computer", serverId),
            if ("ended" in notice.json) HubNotice.Ended(notice.noticeId(), notice.subject())
            else
                HubNotice.Standing(
                    readNotice(notice),
                    notice.optionalLine("title", MAX_TITLE_LENGTH),
                    notice.optionalLine("project", Limits.MAX_PROJECT_NAME_LENGTH),
                    notice.optionalLine("text", MAX_SESSION_LINE_LENGTH),
                ),
        )
    }

    private fun Fields.kept() = listKept("notices", Int.MAX_VALUE, ::readKept)

    private fun Fields.epoch() = text("epoch", Limits.MAX_EPOCH_LENGTH)

    private val follow =
        SessionMethod("hub.follow") { HubNotices(it.epoch(), it.count("seq"), it.kept()) }

    /** Gives the notices after a place in the hub's order, and starts [NOTICES] for later ones. */
    fun follow(after: HubCursor?) =
        SessionCall(
            follow,
            buildJsonObject {
                if (after != null)
                    putJsonObject("after") {
                        put("epoch", after.epoch)
                        put("seq", after.seq)
                    }
            },
        )

    /** What a [NOTICES] event brings, or null when it cannot be read. */
    fun arrived(event: Event): HubNotices? = readOrNull {
        val f = Fields(event.data, "")
        val notices = f.kept()
        HubNotices(f.epoch(), notices.maxOfOrNull { it.seq } ?: 0, notices)
    }

    private inline fun <T> readOrNull(read: () -> T): T? =
        try {
            read()
        } catch (_: JsonReadException) {
            null
        }
}

internal fun Fields.namedComputer() =
    NamedComputer(
        matching("computer", serverId),
        plainName("name", Limits.MAX_MACHINE_NAME_LENGTH),
    )
