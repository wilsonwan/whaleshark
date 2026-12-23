package io.github.wilsonwan.whaleshark.saved

import io.github.wilsonwan.whaleshark.protocol.KeptSetting
import io.github.wilsonwan.whaleshark.protocol.SettingStamp
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private const val JOINED = "joined"
private const val TOLD = "told"

/**
 * What this device had before it took settings from a computer for the first time. The person hears
 * of it once, and only when something chosen on this device changed.
 */
internal class Joined(private val kept: Kept, private val switchOff: () -> Unit) {
    /** [before] is null for a setting this device did not have. */
    private class Change(val before: KeptSetting?, val stamp: SettingStamp)

    private val taken = linkedMapOf<String, Change>()
    private var choiceChanged = false
    private val told
        get() = kept.note(JOINED) == TOLD

    private val tells = MutableStateFlow(false)
    val toTell = tells.asStateFlow()

    fun loaded() {
        tells.value = changes().isNotEmpty()
    }

    private fun changes(): Map<String, Change> =
        (parsed(kept.note(JOINED)?.takeIf { it != TOLD }) as? JsonArray)
            .orEmpty()
            .mapNotNull { it as? JsonObject }
            .mapNotNull { stored ->
                val name = (stored["name"] as? JsonPrimitive)?.content
                val stamp = SettingStamp.readOrNull(stored["stamp"])
                if (name == null || stamp == null) null
                else name to Change(readKept(stored["before"]), stamp)
            }
            .toMap()

    private fun save(text: String) {
        kept.note(JOINED, text)
        loaded()
    }

    /** Call it before the device takes the setting. */
    fun takes(name: String, theirs: KeptSetting, stamp: SettingStamp) {
        if (told) return
        val mine = kept[name]
        if (kept.isChosenHere(name) && readable(name, mine?.value) != readable(name, theirs.value))
            choiceChanged = true
        val earlier = taken[name]?.takeIf { it.stamp == mine?.stamp }
        taken[name] = Change(if (earlier != null) earlier.before else mine, stamp)
    }

    /** Call it when the device took everything that one computer had. */
    fun finish() {
        if (!choiceChanged || told) return
        val all = changes() + taken
        save(
            JsonArray(
                    all.map { (name, change) ->
                        buildJsonObject {
                            put("name", name)
                            put("before", change.before?.json() ?: JsonNull)
                            put("stamp", change.stamp.json())
                        }
                    }
                )
                .toString()
        )
    }

    fun dismiss() = save(TOLD)

    /** Puts back what the device had, except for what was changed since, and stops sharing. */
    fun undo() {
        switchOff()
        for ((name, change) in changes()) {
            if (kept[name]?.stamp != change.stamp) continue
            if (change.before == null) kept.remove(name) else kept.write(name, change.before)
        }
        save(TOLD)
    }
}
