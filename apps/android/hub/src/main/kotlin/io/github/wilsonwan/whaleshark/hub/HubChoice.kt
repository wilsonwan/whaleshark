package io.github.wilsonwan.whaleshark.hub

import io.github.wilsonwan.whaleshark.protocol.HubCursor
import io.github.wilsonwan.whaleshark.protocol.NamedComputer
import io.github.wilsonwan.whaleshark.saved.InStep
import io.github.wilsonwan.whaleshark.saved.Settings
import io.github.wilsonwan.whaleshark.saved.SettingsStorage
import io.github.wilsonwan.whaleshark.saved.SharedSettings
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

private const val REPLACEMENT = "replacement"
private const val HERE = "here"
private const val REACH = "reach"
private const val SET_ASIDE = "set-aside"
private const val STAY = "stay"
private const val OFF = "off"
private const val CURSOR = "cursor"
private const val REMOVED = "removed"
private const val LEFT = "left"
private const val EARLIER = "earlier"

/** Reaching computers through the hub, for all of them on any device of the person. */
data class Reach(
    val on: Boolean = false,
    /** Whether this phone does it too. Another device's choice alone never makes it so. */
    val used: Boolean = false,
    /** The computers that a person left out. */
    val leftOut: Set<String> = emptySet(),
)

data class ChosenHub(
    /** The computer that is chosen on any device of the person, or null. */
    val computer: String? = null,
    /** Whether the person chose or confirmed it on this phone. */
    val here: Boolean = false,
    /** Whether the person put the question about it aside. */
    val setAside: Boolean = false,
    /** Whether this phone keeps a connection to it. */
    val stay: Boolean = true,
    val reach: Reach = Reach(),
    val replacement: Boolean = false,
    val dismissed: String? = null,
    val source: String? = null,
) {
    /** The hub that this phone uses. Another device's choice alone never makes it one. */
    val used
        get() = computer.takeIf { here }
}

/** Which computer is the hub, and what this phone remembers of it. Use it on one thread. */
class HubChoice(private val storage: SettingsStorage, private val shared: SharedSettings) {
    private val notes = mutableMapOf<String, String>()
    private val mutableState = MutableStateFlow(ChosenHub())
    private val unclean = MutableStateFlow(emptyList<NamedComputer>())
    private var loaded = false

    val state: StateFlow<ChosenHub> = mutableState.asStateFlow()

    /** The computers that have not taken off an [earlier] hub yet. */
    val left: StateFlow<List<NamedComputer>> = unclean.asStateFlow()

    val seen = SeenNotices(storage)

    private val watched =
        setOf(Settings.hub.name, Settings.hubReach.name, Settings.hubReachOut.name)

    internal val inStep
        get() = shared.inStep

    internal fun isSame(connection: String) = shared.inStep.value[connection] == InStep.Same

    /** Call it once the shared settings are loaded. */
    suspend fun load() {
        val texts = storage.load()
        notes += texts
        seen.load(texts)
        loaded = true
        unclean.value = names(LEFT)
        look()
        shared.onChange { if (it in watched) look() }
    }

    private fun note(key: String, text: String?) {
        if (notes[key] == text) return
        if (text == null) notes -= key else notes[key] = text
        storage.save(key, text)
    }

    private fun look() {
        if (!loaded) return
        val computer = shared[Settings.hub]
        val previous = state.value.computer ?: notes[HERE] ?: notes[SET_ASIDE]
        if (previous != null && previous != computer) note(REPLACEMENT, computer)
        if (notes[REPLACEMENT] != computer || notes[HERE] == computer) note(REPLACEMENT, null)
        if (notes[HERE] != computer) {
            note(HERE, null)
            note(CURSOR, null)
        }
        if (computer != null && earlier == computer) leave(null, emptyList())
        val leads = shared[Settings.hubReach]
        if (!leads || notes[REACH] != notes[HERE]) note(REACH, null)
        mutableState.value =
            ChosenHub(
                computer,
                here = computer != null && notes[HERE] == computer,
                setAside = computer != null && notes[SET_ASIDE] == computer,
                stay = notes[STAY] != OFF,
                Reach(leads, notes[REACH] != null, shared[Settings.hubReachOut].toSet()),
                replacement = notes[REPLACEMENT] != null,
                dismissed = notes[SET_ASIDE]?.takeIf { computer == null },
                source = shared.source(Settings.hub),
            )
    }

    /**
     * The person chose [computer] on this phone, or null to turn the hub off. A new hub leads to
     * the computers where the earlier one did for this phone.
     */
    fun choose(computer: String?) {
        note(SET_ASIDE, if (computer == null) state.value.computer else null)
        val reach = state.value.reach
        val leads = computer != null && reach.used
        note(HERE, computer)
        note(REACH, computer.takeIf { leads })
        note(CURSOR, null)
        shared[Settings.hub] = computer
        if (reach.on && !leads) shared[Settings.hubReach] = false
        look()
    }

    /** The person wants the hub that another device chose, and what it does there. */
    fun confirm() {
        val (computer) = state.value
        note(HERE, computer)
        if (state.value.reach.on) note(REACH, computer)
        look()
    }

    /** The person lets devices reach the computers through the hub used here, or ends that. */
    internal fun letReach(on: Boolean) {
        note(REACH, notes[HERE].takeIf { on })
        shared[Settings.hubReach] = on
        look()
    }

    internal fun leaveOut(computer: String, out: Boolean) {
        val others = shared[Settings.hubReachOut] - computer
        shared[Settings.hubReachOut] = if (out) others + computer else others
    }

    fun stopUsing() {
        note(HERE, null)
        note(REACH, null)
        setAside()
    }

    fun setAside(computer: String? = state.value.computer) {
        note(SET_ASIDE, computer)
        look()
    }

    fun stay(on: Boolean) {
        note(STAY, if (on) null else OFF)
        look()
    }

    /** Up to where this phone has the hub's notices. */
    var cursor: HubCursor?
        get() {
            val note = notes[CURSOR] ?: return null
            val seq = note.substringBefore(' ').toLongOrNull() ?: return null
            return note
                .substringAfter(' ', "")
                .takeIf { it.isNotEmpty() }
                ?.let {
                    HubCursor(it, seq)
                }
        }
        internal set(value) = note(CURSOR, value?.let { "${it.seq} ${it.epoch}" })

    /** The computers that a person took off the hub, also for the next hub. */
    var removed: List<NamedComputer>
        get() = names(REMOVED)
        internal set(value) = keep(REMOVED, value)

    /** The hub that [left] is about. Null when an older version of the app wrote the list. */
    val earlier: String?
        get() = notes[EARLIER]

    internal fun cleaned(computers: Set<String>) {
        val still = left.value.filter { it.computer !in computers }
        if (still.size != left.value.size) leave(earlier, still)
    }

    internal fun leave(hub: String?, computers: List<NamedComputer>) {
        note(EARLIER, hub.takeIf { computers.isNotEmpty() })
        keep(LEFT, computers)
        unclean.value = computers
    }

    private fun keep(key: String, computers: List<NamedComputer>) =
        note(
            key,
            computers
                .takeIf { it.isNotEmpty() }
                ?.let { all ->
                    JsonObject(all.associate { it.computer to JsonPrimitive(it.name) }).toString()
                },
        )

    private fun names(key: String): List<NamedComputer> =
        try {
            notes[key]
                ?.let { Json.parseToJsonElement(it).jsonObject }
                .orEmpty()
                .map { (computer, name) -> NamedComputer(computer, name.jsonPrimitive.content) }
        } catch (_: SerializationException) {
            emptyList()
        } catch (_: IllegalArgumentException) {
            emptyList()
        }
}
