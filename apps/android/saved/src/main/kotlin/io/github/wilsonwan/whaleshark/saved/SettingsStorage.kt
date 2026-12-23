package io.github.wilsonwan.whaleshark.saved

/** Texts by key that outlast the app. */
interface SettingsStorage {
    suspend fun load(): Map<String, String>

    /** Keeps [text], or nothing for null. The changes are kept in the order of the calls. */
    fun save(key: String, text: String?)
}
