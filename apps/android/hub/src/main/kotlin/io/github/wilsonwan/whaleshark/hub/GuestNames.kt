package io.github.wilsonwan.whaleshark.hub

import io.github.wilsonwan.whaleshark.saved.SettingsStorage

private const val NAMES = "guest-names"
private const val KEPT = 12

/** The names of guests that were used on this phone, the latest first. Use it on one thread. */
class GuestNames(private val storage: SettingsStorage) {
    var used = emptyList<String>()
        private set

    /** Call it before the first [use]. */
    suspend fun load() {
        used = storage.load()[NAMES]?.lines()?.filter { it.isNotEmpty() }.orEmpty()
    }

    /** [name] is one line. */
    fun use(name: String) {
        used = (listOf(name) + (used - name)).take(KEPT)
        storage.save(NAMES, used.joinToString("\n"))
    }
}
