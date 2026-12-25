package io.github.wilsonwan.whaleshark.hub

import io.github.wilsonwan.whaleshark.protocol.LinkSwitch
import io.github.wilsonwan.whaleshark.saved.SettingsStorage

private const val CONFIRMED = "links"
private const val OFF = "links-off"

data class SwitchAt(val computer: String, val switch: LinkSwitch)

/** A switch that this phone still has to turn off at a computer that was away. */
internal data class OffNote(val at: SwitchAt, val hub: String)

/**
 * Which switches the person pressed or confirmed on this phone, for one hub. They stay out of the
 * shared settings, because those pass through the hub. Use it on one thread.
 */
class LinkedNotes(private val storage: SettingsStorage) {
    private var hub: String? = null

    var confirmed = emptySet<SwitchAt>()
        private set

    internal var off = emptySet<OffNote>()
        private set

    internal var isLoaded = false
        private set

    suspend fun load() {
        val texts = storage.load()
        val lines = texts[CONFIRMED]?.lines().orEmpty()
        hub = lines.firstOrNull()
        confirmed = lines.drop(1).mapNotNull { readSwitch(it.split(' ')) }.toSet()
        off =
            texts[OFF]
                ?.lines()
                .orEmpty()
                .mapNotNull { line ->
                    val words = line.split(' ')
                    readSwitch(words.take(2))?.let { at ->
                        words.getOrNull(2)?.let { OffNote(at, it) }
                    }
                }
                .toSet()
        isLoaded = true
    }

    private fun readSwitch(words: List<String>): SwitchAt? {
        val (switch, computer) = words.takeIf { it.size == 2 } ?: return null
        return LinkSwitch.entries.find { it.name == switch }?.let { SwitchAt(computer, it) }
    }

    private fun SwitchAt.line() = "${switch.name} $computer"

    /** Forgets what was confirmed for any other hub. True when the hub is another one. */
    internal fun use(used: String?): Boolean {
        if (used == hub) return false
        hub = used
        keep(emptySet())
        return true
    }

    private fun keep(now: Set<SwitchAt>) {
        confirmed = now
        val text = hub?.takeIf { now.isNotEmpty() }
        storage.save(
            CONFIRMED,
            text?.let { (listOf(it) + now.map { at -> at.line() }).joinToString("\n") },
        )
    }

    internal fun confirm(at: SwitchAt) {
        if (at !in confirmed) keep(confirmed + at)
    }

    internal fun forget(which: (SwitchAt) -> Boolean) {
        if (confirmed.any(which)) keep(confirmed.filterNot(which).toSet())
    }

    private fun keepOff(now: Set<OffNote>) {
        off = now
        val text = now.joinToString("\n") { "${it.at.line()} ${it.hub}" }
        storage.save(OFF, text.ifEmpty { null })
    }

    internal fun turnOff(note: OffNote) = keepOff(off.filter { it.at != note.at }.toSet() + note)

    internal fun isOff(at: SwitchAt) {
        if (off.any { it.at == at }) keepOff(off.filter { it.at != at }.toSet())
    }
}
