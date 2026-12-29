package io.github.wilsonwan.whaleshark.saved

import io.github.wilsonwan.whaleshark.protocol.FollowedSetting
import io.github.wilsonwan.whaleshark.protocol.KeptSetting
import io.github.wilsonwan.whaleshark.protocol.SavedSetting
import io.github.wilsonwan.whaleshark.protocol.ServerSettingName
import io.github.wilsonwan.whaleshark.protocol.removed
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

private const val MET = "met"

/** The protocol's limit for the spellings of one word. */
internal const val MAX_HEARD_AS = 8

/** A computer whose own settings were not the ones that the person's other computers share. */
data class Met(
    val computer: String,
    /** Each setting that differed, with the parts the computer had. */
    val had: Map<FollowedSetting, Map<String, JsonElement>>,
) {
    override fun toString() = "Met($computer, ${had.keys})"
}

internal val serverStamp = Regex("server-[0-9a-f-]{36}")

/** Whether every setting of a computer was made there, so that no device brought it others yet. */
internal fun isUnmet(settings: List<SavedSetting>): Boolean {
    val makers =
        settings
            .filter { ServerSettingName.of(it.name) != null }
            .map { serverStamp.matchAt(it.stamp.by, 0)?.value }
    return makers.firstOrNull() != null && makers.distinct().size == 1
}

private fun spellings(word: JsonElement) =
    ((word as? JsonObject)?.get("heardAs") as? JsonArray).orEmpty().mapNotNull { spelling ->
        (spelling as? JsonPrimitive)?.takeIf { it.isString }?.content
    }

/** A word of two computers with the spellings of both, or null when [kept] has them all. */
internal fun joinedWord(name: String, kept: JsonElement, other: JsonElement): JsonElement? {
    if (ServerSettingName.of(name)?.setting != ServerSettingName.WORDS || kept !is JsonObject)
        return null
    val own = spellings(kept)
    val known = own.map { it.lowercase() }.toSet()
    val heardAs = (own + spellings(other).filter { it.lowercase() !in known }).take(MAX_HEARD_AS)
    if (heardAs.size <= own.size) return null
    return JsonObject(kept + ("heardAs" to JsonArray(heardAs.map(::JsonPrimitive))))
}

/**
 * The computers whose settings differed when this device met them, until the person heard of it.
 */
internal class Meetings(private val kept: Kept) {
    /** [before] is what the others had where the computer's own won, with the winner's stamp. */
    private class Stored(val had: JsonObject, val before: JsonObject)

    private val shown = MutableStateFlow(emptyList<Met>())
    val met = shown.asStateFlow()

    fun loaded() {
        shown.value =
            read().map { (computer, stored) ->
                val had = linkedMapOf<FollowedSetting, MutableMap<String, JsonElement>>()
                for ((name, value) in stored.had) {
                    val own = ServerSettingName.of(name) ?: continue
                    had.getOrPut(own.followed ?: continue) { linkedMapOf() }[own.part] = value
                }
                Met(computer, had)
            }
    }

    private fun read(): Map<String, Stored> =
        (parsed(kept.note(MET)) as? JsonObject)
            .orEmpty()
            .mapNotNull { (computer, value) ->
                val had = (value as? JsonObject)?.get("had") as? JsonObject
                val before = (value as? JsonObject)?.get("before") as? JsonObject
                if (had == null || before == null) null else computer to Stored(had, before)
            }
            .toMap()

    private fun save(computer: String, met: Stored?) {
        val all = read().toMutableMap()
        if (met == null) all -= computer else all[computer] = met
        val json =
            JsonObject(
                all.mapValues { (_, one) ->
                    JsonObject(mapOf("had" to one.had, "before" to one.before))
                }
            )
        kept.note(MET, json.toString())
        loaded()
    }

    /**
     * Notes what differs between here and a computer met now, but not the names and colours of
     * agents, which no computer has for itself. Call it before the device takes any of the
     * computer's settings. [wins] says whether one of them replaces the one here.
     */
    fun note(
        computer: String,
        settings: List<SavedSetting>,
        isMet: (SavedSetting) -> Boolean,
        wins: (SavedSetting) -> Boolean,
    ) {
        val differing = settings.filter { setting ->
            val mine = kept[setting.name]?.value
            val followed = ServerSettingName.of(setting.name)?.followed
            followed != null &&
                followed != FollowedSetting.AGENT_DETAILS &&
                isMet(setting) &&
                mine != null &&
                !mine.removed &&
                !setting.value.removed &&
                mine != setting.value
        }
        if (differing.isEmpty()) return
        fun settingOf(one: SavedSetting) = ServerSettingName.of(one.name)?.setting
        val names = differing.map(::settingOf).toSet()
        val had = settings.filter { settingOf(it) in names && !it.value.removed }
        val before =
            differing.filter(wins).mapNotNull { theirs ->
                kept[theirs.name]?.let { theirs.name to KeptSetting(it.value, theirs.stamp).json() }
            }
        save(
            computer,
            Stored(JsonObject(had.associate { it.name to it.value }), JsonObject(before.toMap())),
        )
    }

    fun forget(computer: String) = save(computer, null)

    /** Puts back what the other computers had, except for what was changed since. */
    fun undo(computer: String) {
        for ((name, json) in read()[computer]?.before.orEmpty()) {
            val before = readKept(json) ?: continue
            if (kept[name]?.stamp == before.stamp) kept.change(name, before.value)
        }
        forget(computer)
    }
}
