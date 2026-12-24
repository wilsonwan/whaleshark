package io.github.wilsonwan.whaleshark

import android.content.Context
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.PermissionMode
import io.github.wilsonwan.whaleshark.protocol.Project
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

/**
 * [over] tells the default that the choice was made over. It holds until that one changes. A choice
 * made in a project with a start of its own counts only there, over that start, which is [own].
 */
internal data class KeptModel(
    val agent: String,
    val choice: ModelChoice,
    val over: String,
    val own: String? = null,
)

internal data class KeptMode(val mode: PermissionMode, val over: String, val own: String? = null)

/** Tells the agent and model that a project starts with by itself from others, or null. */
internal fun Project.ownAgent() = data.startAgent?.let { listOf(id, it).toString() }

internal fun Project.ownMode() = data.startMode?.let { listOf(id, it).toString() }

internal data class Kept(val model: KeptModel? = null, val mode: KeptMode? = null) {
    /** The choices whose default has not changed since. */
    fun under(settings: EntityData.Settings) =
        Kept(
            model?.takeIf { it.over == settings.agentDefault(it.agent) },
            mode?.takeIf { it.over == settings.defaultPermissionMode },
        )
}

internal fun EntityData.Settings.agentDefault(agent: String): String {
    val preset = newSessionAgent?.let { listOf(it.agent, it.model, it.thinkingLevel, it.fast) }
    return listOf(preset, agentPreferences?.get(agent)?.startWith).toString()
}

/** What was last chosen for a new session on each connection. It stays on this phone. */
@Stable
internal class KeptChoices(
    scope: CoroutineScope? = null,
    context: Context? = null,
    io: CoroutineDispatcher = Dispatchers.IO,
) {
    private val store = OrderedPreferences("new-session", scope, context, io)
    private var all by mutableStateOf(emptyMap<String, Kept>())
    private var loaded = false

    fun on(machine: String) = all[machine] ?: Kept()

    suspend fun load() {
        val stored = store.read { file ->
            file.all.mapNotNull { (machine, text) ->
                (text as? String)?.let { machine to read(it) }
            }
        }
        val early = all
        loaded = true
        all =
            stored.orEmpty().toMap() +
                early.mapValues { (machine, kept) ->
                    val before = stored.orEmpty().toMap()[machine]
                    Kept(kept.model ?: before?.model, kept.mode ?: before?.mode)
                }
        early.keys.forEach(::save)
    }

    fun keep(machine: String, kept: Kept) {
        if (kept == on(machine)) return
        all = all + (machine to kept)
        if (loaded) save(machine)
    }

    fun forget(machine: String) {
        all = all - machine
        store.save { remove(machine) }
    }

    private fun save(machine: String) {
        val kept = on(machine)
        store.save { putString(machine, write(kept)) }
    }
}

private fun write(kept: Kept) = buildJsonObject {
    kept.model?.let {
        putJsonObject("model") {
            put("agent", it.agent)
            put("model", it.choice.model)
            put("level", it.choice.level)
            put("fast", it.choice.fast)
            put("over", it.over)
            it.own?.let { own -> put("own", own) }
        }
    }
    kept.mode?.let {
        putJsonObject("mode") {
            put("mode", it.mode.wire)
            put("over", it.over)
            it.own?.let { own -> put("own", own) }
        }
    }
}
    .toString()

private fun read(text: String): Kept =
    try {
        val stored = Json.parseToJsonElement(text).jsonObject
        Kept(
            stored["model"]?.jsonObject?.let {
                KeptModel(
                    it.text("agent") ?: return@let null,
                    ModelChoice(
                        it.text("model"),
                        it.text("level"),
                        it["fast"]?.jsonPrimitive?.booleanOrNull == true,
                    ),
                    it.text("over") ?: return@let null,
                    it.text("own"),
                )
            },
            stored["mode"]?.jsonObject?.let { entry ->
                val mode = PermissionMode.entries.find { it.wire == entry.text("mode") }
                KeptMode(
                    mode ?: return@let null,
                    entry.text("over") ?: return@let null,
                    entry.text("own"),
                )
            },
        )
    } catch (_: IllegalArgumentException) {
        Kept()
    }
