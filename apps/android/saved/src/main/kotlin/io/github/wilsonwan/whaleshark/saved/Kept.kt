package io.github.wilsonwan.whaleshark.saved

import io.github.wilsonwan.whaleshark.protocol.KeptSetting
import io.github.wilsonwan.whaleshark.protocol.SettingStamp
import java.util.UUID
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private const val SETTING = "setting."
private const val DEVICE = "device"

private fun randomHex(digits: Int) = "${UUID.randomUUID()}".replace("-", "").take(digits)

internal fun parsed(text: String?): JsonElement? =
    try {
        text?.let(Json::parseToJsonElement)
    } catch (_: SerializationException) {
        null
    }

internal fun KeptSetting.json() = buildJsonObject {
    put("value", value)
    this@json.stamp?.let { put("stamp", it.json()) }
}

internal fun readKept(json: JsonElement?): KeptSetting? {
    val stored = json as? JsonObject ?: return null
    return KeptSetting(stored["value"] ?: return null, SettingStamp.readOrNull(stored["stamp"]))
}

/**
 * Every setting this device has for all devices, by its whole name, and what it notes beside them.
 * Use it on one thread.
 */
internal class Kept(private val storage: SettingsStorage, val now: () -> Long) {
    private val settings = linkedMapOf<String, KeptSetting>()
    private val notes = mutableMapOf<String, String>()
    private val listeners = mutableListOf<(String) -> Unit>()
    private var loaded = false

    /** Two devices with a copy of one storage must never make the same stamp. */
    private val process = randomHex(8)
    val device by lazy {
        note(DEVICE)?.takeIf { Regex("[0-9a-f]{12}").matches(it) }
            ?: randomHex(12).also { note(DEVICE, it) }
    }
    private val by
        get() = "$device-$process"

    /** What was kept before the app started. A change made since then stays. */
    suspend fun load() {
        if (loaded) return
        loaded = true
        for ((key, text) in storage.load()) {
            if (!key.startsWith(SETTING)) {
                notes.putIfAbsent(key, text)
                continue
            }
            val name = key.removePrefix(SETTING)
            if (name in settings) continue
            settings[name] = readKept(parsed(text)) ?: continue
            announce(name)
        }
    }

    val names
        get() = settings.keys.toList()

    operator fun get(name: String): KeptSetting? = settings[name]

    fun write(name: String, setting: KeptSetting) {
        settings[name] = setting
        storage.save(SETTING + name, setting.json().toString())
        announce(name)
    }

    fun remove(name: String) {
        settings.remove(name) ?: return
        storage.save(SETTING + name, null)
        announce(name)
    }

    /** Keeps a change made here and now. Choosing what is chosen already is no change. */
    fun change(name: String, value: JsonElement) {
        val before = settings[name]
        if (before?.value != value)
            write(name, KeptSetting(value, SettingStamp.next(before?.stamp, now(), by)))
    }

    /** Keeps what the app found out by itself, which loses to every change a person made since. */
    fun correct(name: String, value: JsonElement) {
        val before = settings[name] ?: return
        val stamp = before.stamp?.corrected(value) ?: return
        if (before.value != value) write(name, KeptSetting(value, stamp))
    }

    fun lowest() = SettingStamp.lowest(by)

    fun firstMet() = SettingStamp.firstMet(by)

    fun isOwn(stamp: SettingStamp) = stamp.by.startsWith("$device-")

    /** Whether the value was chosen on this device, as far as that is known. */
    fun isChosenHere(name: String): Boolean {
        val own = settings[name] ?: return false
        return own.stamp?.let(::isOwn) ?: !isDefault(name, own.value)
    }

    /** What is noted under [key], which is no setting. */
    fun note(key: String): String? = notes[key]

    fun note(key: String, text: String?) {
        if (notes[key] == text) return
        if (text == null) notes.remove(key) else notes[key] = text
        storage.save(key, text)
    }

    fun onChange(listener: (name: String) -> Unit) {
        listeners += listener
    }

    private fun announce(name: String) = listeners.toList().forEach { it(name) }
}

private fun <T> Setting<T>.standard() = write(initial)

/** Whether a value is what everybody begins with, so that nobody can tell if it was chosen. */
internal fun isDefault(name: String, value: JsonElement) =
    Settings.all[name.substringBefore('/')]?.standard() == value

private fun <T> Setting<T>.readable(value: JsonElement?) =
    write((value?.let(read) ?: Known(initial)).value)

/** The value this version uses, or the value as it is for a setting it does not have. */
internal fun readable(name: String, value: JsonElement?): JsonElement? {
    val setting = Settings.all[name.substringBefore('/')] ?: return value
    return setting.readable(value)
}
