package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

/** What a guest sees: the whole session, or only what comes after the link was made. */
enum class GuestScope(val wire: String) {
    NEW("new"),
    ALL("all"),
}

enum class GuestTime(val wire: String) {
    HOUR("hour"),
    DAY("day"),
    WEEK("week"),
}

/** Whom the links are for: the hub alone, the person's Tailscale network, or everybody. */
enum class GuestAudience(val wire: String) {
    HERE("here"),
    NETWORK("network"),
    ANYONE("anyone"),
}

/** How the way in from outside stands. */
enum class GuestWay(val wire: String) {
    /** Nobody outside is let in. */
    OFF("off"),
    /** It opens with the next link. */
    READY("ready"),
    /** It goes on by itself. */
    BUSY("busy"),
    /** It waits for the person. */
    STEP("step"),
    /** Guests are let in. */
    ON("on"),
    /** It goes on only after [Guests.lookAgain]. */
    STOPPED("stopped"),
}

/** A session of another [computer], which its person lent there. */
data class GuestSource(val computer: String, val loan: String)

/** What a person chose for a guest of a [session]. */
data class GuestChoice(
    val session: String,
    val name: String,
    val scope: GuestScope,
    val lasts: GuestTime,
)

data class GuestLink(
    val id: String,
    val choice: GuestChoice,
    /** Null for a session of the hub itself. */
    val from: GuestSource?,
    val until: Long,
    /** When a browser opened it. No other browser can from then on. */
    val openedAt: Long?,
    /** How many pages show it now. */
    val watching: Long,
    val problem: String?,
)

data class GuestLoan(
    val id: String,
    val choice: GuestChoice,
    val until: Long,
    /** Whether the hub was sent a copy. */
    val used: Boolean,
    val watching: Long,
    val problem: String?,
)

/** [act] says that the person has to do something. */
data class GuestNote(val text: String, val act: Boolean)

data class GuestsOutside(
    val to: GuestAudience,
    val way: GuestWay,
    val text: String?,
    /** The page of Tailscale where the person does the step. */
    val link: String?,
    /** The public name that the person is asked to agree to, with [Guests.outside]. */
    val confirm: String?,
    /** The public name that the person agreed to. */
    val name: String?,
    val notes: List<GuestNote>,
    /** Whether the hub holds a sign-in to Tailscale. */
    val signedIn: Boolean,
)

data class GuestState(
    val on: Boolean,
    /** Why it cannot be switched on there, for a person. */
    val closed: String?,
    /** The oldest first. One that ended is gone. */
    val links: List<GuestLink>,
    /** Null where the computer is not the hub, or is too old for this. */
    val outside: GuestsOutside?,
    val loans: List<GuestLoan>,
)

/** [address] holds the secret of the link. The server cannot give it again. */
class MadeGuestLink(val link: GuestLink, val address: String)

/** The part of a server that lets guests watch one session in a browser, through a link. */
object Guests {
    const val FEATURE = "guests"
    /** The feature of a server that lends its sessions to the hub, and shares lent ones as it. */
    const val LOANS = "guest-loans"
    const val CHANGED = "guests.changed"
    const val MAX_NAME_LENGTH = 60

    /** What an app has to say where a link is made. */
    const val HIDING =
        "Whaleshark hides the secrets it can recognise. That is a help and not a promise: look at what the session says before you share it."

    private const val MAX_LINKS = 10
    private const val MAX_LOANS = 20
    private const val MAX_NOTES = 5
    private const val MAX_TEXT_LENGTH = 400
    private const val MAX_PROBLEM_LENGTH = 300
    private const val MAX_PUBLIC_NAME_LENGTH = 253
    private const val MAX_ADDRESS_LENGTH = 500
    private val id = Regex("[A-Za-z0-9_-]{16}")
    private const val LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
    internal val publicName = Regex("(?:$LABEL\\.){2,}$LABEL")
    private val stepLink = Regex("https://(?:login\\.)?tailscale\\.com/[\\x21-\\x7e]*")

    /** [name] as servers take it for a guest, or null when nothing of it is left. */
    fun nameOf(name: String) = plainNameOf(name, MAX_NAME_LENGTH)

    private fun <T> Fields.oneOf(key: String, all: List<T>, wire: (T) -> String): T {
        val word = string(key)
        return all.find { wire(it) == word } ?: invalid(at(key), "unexpected word")
    }

    private fun Fields.problem() =
        if ("problem" in json) text("problem", MAX_PROBLEM_LENGTH) else null

    private fun Fields.choice() =
        GuestChoice(
            text("session", ProtocolLimits.MAX_ENTITY_ID_LENGTH),
            plainName("name", MAX_NAME_LENGTH),
            oneOf("scope", GuestScope.entries) { it.wire },
            oneOf("lasts", GuestTime.entries) { it.wire },
        )

    private fun readSource(f: Fields) =
        GuestSource(f.matching("computer", serverId), f.matching("loan", id))

    private fun readLink(f: Fields) =
        GuestLink(
            f.matching("id", id),
            f.choice(),
            if ("from" in f.json) readSource(f.fields("from")) else null,
            f.count("until"),
            if (f.required("openedAt") is JsonNull) null else f.count("openedAt"),
            f.count("watching"),
            f.problem(),
        )

    private fun readLoan(f: Fields) =
        GuestLoan(
            f.matching("id", id),
            f.choice(),
            f.count("until"),
            f.boolean("used"),
            f.count("watching"),
            f.problem(),
        )

    private fun Fields.optionalName(key: String) =
        if (key in json) matching(key, publicName, MAX_PUBLIC_NAME_LENGTH) else null

    internal fun readOutside(f: Fields) =
        GuestsOutside(
            f.oneOf("to", GuestAudience.entries) { it.wire },
            f.oneOf("is", GuestWay.entries) { it.wire },
            if ("text" in f.json) f.text("text", MAX_TEXT_LENGTH) else null,
            if ("link" in f.json) f.matching("link", stepLink) else null,
            f.optionalName("confirm"),
            f.optionalName("name"),
            f.list("notes", max = MAX_NOTES) {
                GuestNote(it.text("text", MAX_TEXT_LENGTH), it.boolean("act"))
            },
            f.boolean("signedIn"),
        )

    private fun readState(f: Fields) =
        GuestState(
            f.boolean("on"),
            if ("closed" in f.json) f.text("closed", MAX_PROBLEM_LENGTH) else null,
            f.list("links", max = MAX_LINKS, read = ::readLink),
            if ("outside" in f.json) readOutside(f.fields("outside")) else null,
            if ("loans" in f.json) f.list("loans", max = MAX_LOANS, read = ::readLoan)
            else emptyList(),
        )

    private fun readMade(f: Fields) =
        MadeGuestLink(readLink(f.fields("link")), f.text("address", MAX_ADDRESS_LENGTH))

    private fun call(name: String, params: JsonObjectBuilder.() -> Unit = {}) =
        SessionCall(SessionMethod(name) { Unit }, buildJsonObject(params))

    private fun JsonObjectBuilder.put(choice: GuestChoice) {
        put("session", entityId(choice.session))
        put("name", choice.name)
        put("scope", choice.scope.wire)
        put("lasts", choice.lasts.wire)
    }

    /** Gives the state, and starts [CHANGED] for each later change. */
    fun subscribe() =
        SessionCall(SessionMethod("guests.subscribe", ::readState), JsonObject(emptyMap()))

    /** The state in a [CHANGED] event, or null when it cannot be read. */
    fun changed(event: Event): GuestState? =
        try {
            readState(Fields(event.data, ""))
        } catch (_: JsonReadException) {
            null
        }

    /** Switches guest links on or off, which ends every link. [by] is the id of this app. */
    fun switch(on: Boolean, by: String) =
        call("guests.switch") {
            put("on", on)
            put("by", by)
        }

    /**
     * Chooses whom the links are for. Whoever agrees to a public name calls it again with that
     * [name]. [forget] goes with [GuestAudience.HERE] alone and also signs out of Tailscale.
     */
    fun outside(to: GuestAudience, by: String, name: String? = null, forget: Boolean = false) =
        call("guests.outside") {
            put("to", to.wire)
            if (name != null) put("name", name)
            put("forget", forget)
            put("by", by)
        }

    fun lookAgain() = call("guests.lookAgain")

    /** Lends a session to the hub for one link, and gives the id of the loan. */
    fun lend(choice: GuestChoice, renews: String? = null) =
        SessionCall(
            SessionMethod("guests.lend") { readLoan(it.fields("loan")).id },
            buildJsonObject {
                put(choice)
                if (renews != null) put("renews", renews)
            },
        )

    fun takeBack(loan: String) = call("guests.takeBack") { put("loan", loan) }

    fun make(choice: GuestChoice, from: GuestSource?) =
        SessionCall(
            SessionMethod("guests.make", ::readMade),
            buildJsonObject {
                put(choice)
                put("suggest", false)
                if (from != null)
                    putJsonObject("from") {
                        put("computer", from.computer)
                        put("loan", from.loan)
                    }
                put("files", false)
            },
        )

    /** One to a lent session needs another [loan] of it. The link that was there ends. */
    fun renew(link: String, loan: String?) =
        SessionCall(
            SessionMethod("guests.renew", ::readMade),
            buildJsonObject {
                put("link", link)
                if (loan != null) put("loan", loan)
            },
        )

    fun stop(link: String) = call("guests.stop") { put("link", link) }
}
