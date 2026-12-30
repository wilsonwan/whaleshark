package io.github.wilsonwan.whaleshark.saved

import io.github.wilsonwan.whaleshark.protocol.KeptSetting
import io.github.wilsonwan.whaleshark.protocol.isOldProjectRemoval
import io.github.wilsonwan.whaleshark.protocol.isUnusedProjectSetting
import io.github.wilsonwan.whaleshark.sessions.MachineLink
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** How far the settings here and on one computer are the same. */
sealed interface InStep {
    data object Same : InStep

    data object Off : InStep

    data object Exchanging : InStep

    data object OldServer : InStep

    /** The clocks are too far apart. */
    data object Clock : InStep

    /** [last] is when they were the same, in milliseconds since the epoch, or null for never. */
    data class NotConnected(val last: Long?) : InStep

    data class Failed(val last: Long?) : InStep

    /** The computer has no room for this many. */
    data class Refused(val settings: Int) : InStep
}

private const val SWITCH = "same-everywhere"
private const val OFF = "off"
private const val LAST = "in-step"
private const val SEEN = "seen"
private const val MOVED = "moved."
private const val DONE = "done"

/**
 * The settings that are the same on every device of the person, and the computers this device keeps
 * them the same with. Use it on one thread, which [scope] runs on too. Without a [scope] it follows
 * no computer.
 */
class SharedSettings(
    storage: SettingsStorage,
    private val scope: CoroutineScope? = null,
    now: () -> Long = System::currentTimeMillis,
) {
    private val kept = Kept(storage, now)
    private val joined = Joined(kept) { shareWithOthers(false) }
    private val meetings = Meetings(kept)
    private val links = linkedMapOf<String, Link>()
    private val steps = MutableStateFlow(emptyMap<String, InStep>())
    private val switch = MutableStateFlow(true)

    /** Whether this device shares its settings with the person's others. */
    val sharing: StateFlow<Boolean> = switch.asStateFlow()

    /** How far each computer that is followed has the settings of this device. */
    val inStep: StateFlow<Map<String, InStep>> = steps.asStateFlow()

    /** Whether to say that settings chosen here changed when they met the person's others. */
    val joinedToTell: StateFlow<Boolean> = joined.toTell

    /** The computers to say of that their own settings differed. */
    val met: StateFlow<List<Met>> = meetings.met

    /** What this app says of itself when the person changes something in it. */
    val app
        get() = kept.device

    /** The computer that wrote the setting, or an empty name for an unidentified remote device. */
    fun source(setting: Setting<*>): String? {
        val stamp = kept[setting.name]?.stamp ?: return null
        if (kept.isOwn(stamp)) return null
        return serverStamp.matchAt(stamp.by, 0)?.value?.removePrefix("server-").orEmpty()
    }

    val colourThemes: Map<String, JsonElement>
        get() =
            kept.names
                .filter { it.startsWith("colourTheme/") }
                .associate { it.substringAfter('/') to checkNotNull(kept[it]).value }

    val prompts = SavedPrompts(kept)

    val computers = ComputerList(kept) { switch.value }

    private val exchange =
        object : Exchange {
            override val kept = this@SharedSettings.kept
            override val joined = this@SharedSettings.joined
            override val meetings = this@SharedSettings.meetings
            override val on
                get() = switch.value

            override fun last(computer: String) = lastTimes()[computer]

            override fun inStepNow(computer: String) =
                kept.note(
                    LAST,
                    JsonObject(
                            (lastTimes() + (computer to kept.now())).mapValues { (_, at) ->
                                JsonPrimitive(at)
                            }
                        )
                        .toString(),
                )

            override fun publish() {
                steps.value = links.mapValues { (_, link) -> link.inStep }
            }
        }

    init {
        kept.onChange { name ->
            if (!switch.value) return@onChange
            for (link in links.values) {
                link.offer(name)
                link.sendSoon()
            }
        }
    }

    private fun lastTimes(): Map<String, Long> =
        (parsed(kept.note(LAST)) as? JsonObject)
            .orEmpty()
            .mapNotNull { (computer, at) ->
                (at as? JsonPrimitive)?.content?.toLongOrNull()?.let { computer to it }
            }
            .toMap()

    /** Reads what was kept before the app started. Call it before [follow]. */
    suspend fun load() {
        kept.load()
        switch.value = kept.note(SWITCH) != OFF
        computers.look()
        joined.loaded()
        meetings.loaded()
    }

    /** The value in use, which is the default when this version does not know the one kept. */
    operator fun <T> get(setting: Setting<T>): T =
        (kept[setting.name]?.value?.let(setting.read) ?: Known(setting.initial)).value

    /**
     * As [get], for a setting with a value for each computer. Null when it has none for [computer].
     */
    fun <T> of(setting: Setting<T>, computer: String): T? =
        kept["${setting.name}/$computer"]?.value?.let(setting.read)?.value

    operator fun <T> set(setting: Setting<T>, value: T) =
        kept.change(setting.name, setting.write(value))

    /** Keeps a value the app corrected by itself. Every change a person made since wins. */
    fun <T> correct(setting: Setting<T>, value: T) =
        kept.correct(setting.name, setting.write(value))

    /**
     * Gives each of the settings [to] the value of [from] where it has none yet, whether or not
     * this version has a use for them.
     */
    fun copyWhereMissing(from: String, to: List<String>) {
        val value = kept[from]?.value ?: return
        for (name in to) if (kept[name] == null) kept.change(name, value)
    }

    /**
     * Removes what was shared about projects that are on no computer any more, for every device.
     * [keys] are those of the projects of every computer of the person.
     */
    fun forgetUnusedProjects(keys: Set<String>) {
        val now = kept.now()
        for (name in kept.names) {
            val setting = kept[name] ?: continue
            if (isOldProjectRemoval(name, setting, now)) kept.remove(name)
            else if (isUnusedProjectSetting(name, setting, keys, now)) kept.change(name, JsonNull)
        }
    }

    /** Calls [listener] with the name of each setting that changed. */
    fun onChange(listener: (name: String) -> Unit) = kept.onChange(listener)

    /**
     * Moves over what an earlier version kept in [place] with [move], once. The values have no
     * stamp, since nobody knows when they were chosen.
     */
    fun moveEarlier(place: String, move: Earlier.() -> Unit) {
        if (kept.note(MOVED + place) != null) return
        Earlier(kept).move()
        kept.note(MOVED + place, DONE)
    }

    class Earlier internal constructor(private val kept: Kept) {
        /** Null for a value the earlier version did not keep. */
        operator fun <T> set(setting: Setting<T>, value: T?) {
            if (value != null && kept[setting.name] == null)
                kept.write(setting.name, KeptSetting(setting.write(value)))
        }
    }

    fun shareWithOthers(share: Boolean) {
        if (switch.value == share) return
        switch.value = share
        kept.note(SWITCH, if (share) null else OFF)
        computers.look()
        for (link in links.values) link.start()
        exchange.publish()
    }

    /** Keeps the settings here and on a computer the same while it is connected. */
    fun follow(computer: String, server: MachineLink) {
        links.remove(computer)?.close()
        links[computer] = Link(computer, server, scope ?: return, exchange)
        exchange.publish()
    }

    fun leave(computer: String) {
        links.remove(computer)?.close()
        exchange.publish()
    }

    fun dismissJoined() = joined.dismiss()

    /** Puts back what this device had before it met the person's others, and stops sharing. */
    fun undoJoined() = joined.undo()

    fun forgetMet(computer: String) = meetings.forget(computer)

    /**
     * Gives the other computers what they had before they met this one. Call it once the computer
     * keeps [Met.had] for itself.
     */
    fun undoMet(computer: String) = meetings.undo(computer)

    private fun seen() = (parsed(kept.note(SEEN)) as? JsonObject).orEmpty()

    /** Whether another device changed one of [settings] since [markSeen], or ever before it. */
    fun changedElsewhere(settings: List<Setting<*>>): Boolean {
        val seen = seen()
        return settings.any { setting ->
            val one = kept[setting.name]
            val stamp = one?.stamp
            when {
                one == null || stamp == null || kept.isOwn(stamp) -> false
                setting.name in seen -> seen[setting.name] != one.value
                else -> !isDefault(setting.name, one.value)
            }
        }
    }

    /** Remembers [settings] as they are, for [changedElsewhere], and [note] for [seenBeside]. */
    fun markSeen(settings: List<Setting<*>>, note: String) {
        val now = settings.associate { it.name to (kept[it.name]?.value ?: JsonNull) }
        val beside: Pair<String, JsonElement> = "#" to JsonPrimitive(note)
        kept.note(SEEN, JsonObject(seen() + now + beside).toString())
    }

    val seenBeside: String?
        get() = (seen()["#"] as? JsonPrimitive)?.content
}
