package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * When a setting was changed, in an order that every device and server agrees on. [at] is in
 * milliseconds since the epoch, [count] orders the changes made at one time, and [by] names the
 * device that made the change and its process.
 */
data class SettingStamp(val at: Long, val count: Long, val by: String) : Comparable<SettingStamp> {
    override fun compareTo(other: SettingStamp) =
        compareValuesBy(this, other, { it.at }, { it.count }, { it.by })

    /** Whether a value is as a server or device kept it before there were stamps. */
    val lowest
        get() = at == 0L && count == 0L

    /** Whether nobody knows when the value was chosen. */
    val undated
        get() = at == 0L

    /** Such a stamp counts as none, so that a wrong clock cannot win for longer than that. */
    fun tooFarAhead(now: Long) = at > now + MAX_AHEAD_MS

    /**
     * The stamp for a [value] that an app corrects by itself. It is newer than this one and older
     * than every later change, also one made at the same time. Null when this one was corrected so
     * often that it has no room for more. The same correction has the same stamp on every device.
     */
    fun corrected(value: JsonElement): SettingStamp? {
        val hash = value.toString().hashCode().toUInt().toString(16).padStart(8, '0')
        return copy(by = "$by-$hash").takeIf { maker.matches(it.by) }
    }

    fun json() = buildJsonObject {
        put("at", at)
        put("count", count)
        put("by", by)
    }

    companion object {
        /** Longer than the 14 hours that a clock set to the wrong time zone can be off. */
        const val MAX_AHEAD_MS = 24 * 60 * 60 * 1000L

        private val maker = Regex("[0-9a-z-]{1,64}")

        /** The stamp of a change made now to a setting that has [before]: always a newer one. */
        fun next(before: SettingStamp?, now: Long, by: String) =
            when {
                before == null || before.at < now || before.tooFarAhead(now) ->
                    SettingStamp(now, 0, by)
                before.count < MAX_SAFE_INTEGER -> SettingStamp(before.at, before.count + 1, by)
                else -> SettingStamp(before.at + 1, 0, by)
            }

        /** The stamp of a value kept before there were stamps. */
        fun lowest(by: String) = SettingStamp(0, 0, by)

        /** The stamp for such a value of the computer met first. */
        fun firstMet(by: String) = SettingStamp(0, 1, by)

        internal fun read(data: Fields): SettingStamp {
            val by = data.string("by")
            if (!maker.matches(by)) invalid(data.at("by"), "invalid maker")
            return SettingStamp(data.count("at"), data.count("count"), by)
        }

        /** Null for anything that is not a stamp. */
        fun readOrNull(json: JsonElement?): SettingStamp? =
            try {
                (json as? JsonObject)?.let { read(Fields(it, "")) }
            } catch (_: JsonReadException) {
                null
            }
    }
}

/** What a device or a server has for one setting. Without a [stamp] it is from before stamps. */
class KeptSetting(val value: JsonElement, val stamp: SettingStamp? = null)

enum class NewestSetting {
    MINE,
    THEIRS,
    NEITHER,
}

/** Whose copy of a setting is the newest at the time [now], by the clock of the one who asks. */
fun newestSetting(mine: KeptSetting?, theirs: KeptSetting?, now: Long): NewestSetting {
    val own = mine?.stamp?.takeIf { !it.tooFarAhead(now) }
    val other = theirs?.stamp?.takeIf { !it.tooFarAhead(now) }
    return when {
        own != null && other != null -> {
            val order = own.compareTo(other)
            if (order == 0) NewestSetting.NEITHER
            else if (order > 0) NewestSetting.MINE else NewestSetting.THEIRS
        }
        other != null -> NewestSetting.THEIRS
        mine != null -> NewestSetting.MINE
        else -> NewestSetting.NEITHER
    }
}

/** A setting as devices and servers exchange it. The value is any JSON, also one unknown here. */
class SavedSetting(val name: String, val value: JsonElement, val stamp: SettingStamp) {
    internal fun json() = buildJsonObject {
        put("name", name)
        put("value", value)
        put("stamp", stamp.json())
    }
}

/** A setting a server did not keep. The set of reasons is open. */
data class RefusedSetting(val name: String, val reason: String) {
    companion object {
        const val OLDER = "older"
        const val AHEAD = "ahead"
    }
}

/** What a server that announces [FEATURE] keeps for the person's other devices. */
object SavedSettings {
    const val FEATURE = "saved-settings"
    const val SESSION_PIN_ORDER = "session-pin-order"
    const val KEPT_FILTERS = "kept-filters"
    const val CHANGED = "savedSettings.changed"

    /** The most settings in one [put]. */
    const val MAX_PUT = 500

    private fun readSettings(data: Fields) =
        data.list("settings", max = Int.MAX_VALUE) {
            SavedSetting(
                it.string("name"),
                it.required("value"),
                SettingStamp.read(it.fields("stamp")),
            )
        }

    val subscribe = SessionMethod("savedSettings.subscribe", ::readSettings)

    /** Gives every setting the server keeps, and starts [CHANGED] for each later change. */
    fun subscribe() = SessionCall(subscribe, JsonObject(emptyMap()))

    val put =
        SessionMethod("savedSettings.put") { data ->
            data.list("refused", max = Int.MAX_VALUE) {
                RefusedSetting(it.string("name"), it.string("reason"))
            }
        }

    fun put(settings: List<SavedSetting>): SessionCall<List<RefusedSetting>> {
        require(settings.size <= MAX_PUT)
        return SessionCall(
            put,
            buildJsonObject { put("settings", JsonArray(settings.map { it.json() })) },
        )
    }

    /** The settings of a [CHANGED] event, or null when they cannot be read. */
    fun changed(event: Event): List<SavedSetting>? =
        try {
            readSettings(Fields(event.data, ""))
        } catch (_: JsonReadException) {
            null
        }
}

/** The settings of a server that follow the person to every computer. */
enum class FollowedSetting(val wire: String) {
    NEW_SESSION_AGENT("newSessionAgent"),
    BRANCH_PREFIX("branchPrefix"),
    BRANCH_NAMING("branchNaming"),
    BRANCH_INSTRUCTIONS("branchInstructions"),
    TITLE_INSTRUCTIONS("titleInstructions"),
    GIT_TEXT_STYLE("gitTextStyle"),
    GIT_TEXT_RULES("gitTextRules"),
    PULL_REQUEST_TEMPLATE("pullRequestTemplate"),
    DROP_AGENT_CREDIT("dropAgentCredit"),
    PROMPT_SUGGESTIONS("promptSuggestions"),
    CONTINUE_AFTER_LIMIT("continueAfterLimit"),
    SNOOZE_UNTIL_LIMIT("snoozeUntilLimit"),
    WORKTREE_SWEEP("worktreeSweep"),
    WORKTREE_IDLE_DAYS("worktreeIdleDays"),
    UPDATE_BY_ITSELF("updateByItself"),
    PRICE_OVERRIDES("priceOverrides"),
    MODEL_ALIASES("modelAliases"),
    ONLY_MODELS("onlyModels"),
    AGENT_PREFERENCES("agentPreferences"),
    AGENT_DETAILS("agentDetails");

    companion object {
        fun of(wire: String) = entries.find { it.wire == wire }
    }
}

/** The setting or list of a server that a name is of, and the entry of it, which may be empty. */
data class ServerSettingName(val setting: String, val part: String) {
    val followed
        get() = FollowedSetting.of(setting)

    companion object {
        const val WORDS = "words"
        private const val PREFIX = "server."

        /** Null for any other name. */
        fun of(name: String): ServerSettingName? {
            if (!name.startsWith(PREFIX)) return null
            val rest = name.removePrefix(PREFIX)
            return ServerSettingName(rest.substringBefore('/'), rest.substringAfter('/', ""))
        }
    }
}

/**
 * The value that the [parts] of a setting make, as `settings.update` takes it, or null when they
 * make none. What stays with a computer in its [preferences] and [details] is kept as it is there.
 */
fun settingOfParts(
    setting: FollowedSetting,
    parts: Map<String, JsonElement>,
    preferences: Map<String, AgentPreference>,
    details: Map<String, AgentDetail> = emptyMap(),
): JsonElement? =
    when (setting) {
        FollowedSetting.MODEL_ALIASES,
        FollowedSetting.PRICE_OVERRIDES -> JsonArray(parts.toSortedMap().values.toList())
        FollowedSetting.ONLY_MODELS -> JsonObject(parts.toSortedMap())
        FollowedSetting.AGENT_PREFERENCES -> agentPreferencesOf(parts, preferences)
        FollowedSetting.AGENT_DETAILS -> agentDetailsOf(parts, details)
        else -> parts[""]
    }

private fun agentPreferencesOf(
    parts: Map<String, JsonElement>,
    now: Map<String, AgentPreference>,
): JsonObject {
    val agents =
        now.mapValuesTo(linkedMapOf()) { (_, preference) ->
            preference
                .copy(hidden = emptyList(), order = emptyList(), added = emptyList(), only = null)
                .json()
        }
    val added = linkedMapOf<String, MutableList<JsonObject>>()
    for ((part, value) in parts.toSortedMap()) {
        if (value !is JsonObject) continue
        val agent = part.substringBefore('/')
        if ('/' in part)
            added.getOrPut(agent) { mutableListOf() } +=
                JsonObject(value + ("id" to JsonPrimitive(part.substringAfter('/'))))
        else agents[agent] = JsonObject(agents[agent].orEmpty() + value)
    }
    for ((agent, models) in added) agents[agent] =
        JsonObject(
            agents[agent].orEmpty() + ("added" to buildJsonArray { models.forEach { add(it) } })
        )
    return JsonObject(agents.filterValues { it.isNotEmpty() })
}

/** Gives a computer [values] of its own for settings that otherwise follow the person. */
fun keepSettingsHere(values: Map<FollowedSetting, JsonElement>): SessionCall<Unit> {
    require(values.isNotEmpty())
    return SessionCall(
        SessionMethods.updateSettings,
        buildJsonObject {
            for ((setting, value) in values) put(setting.wire, value)
            put("scope", SettingsScope.HERE.wire)
        },
    )
}

/** Makes a computer use the values that every other computer has for [settings]. */
fun followSharedSettings(settings: Collection<FollowedSetting>): SessionCall<Unit> {
    require(settings.isNotEmpty())
    return SessionCall(
        SessionMethods.followSettings,
        buildJsonObject { put("names", buildJsonArray { settings.forEach { add(it.wire) } }) },
    )
}

/** Whether a value was removed, which is kept so that it does not come back. */
val JsonElement.removed
    get() = this is JsonNull
