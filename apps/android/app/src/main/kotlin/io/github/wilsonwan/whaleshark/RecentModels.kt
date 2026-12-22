package io.github.wilsonwan.whaleshark

import android.content.Context
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

internal data class UsedModel(val agent: String, val model: String, val name: String)

/** The models last used on each connection, the newest first. They stay on this phone. */
@Stable
internal class RecentModels(
    scope: CoroutineScope? = null,
    context: Context? = null,
    io: CoroutineDispatcher = Dispatchers.IO,
) {
    private val store = OrderedPreferences("recent-models", scope, context, io)
    private var used by mutableStateOf(emptyMap<String, List<UsedModel>>())
    private var loaded = false

    fun on(machine: String) = used[machine].orEmpty()

    suspend fun load() {
        val stored = store.read { file ->
            file.all.mapNotNull { (machine, text) ->
                (text as? String)?.let { machine to read(it) }
            }
        }
        val early = used
        loaded = true
        used =
            early +
                stored.orEmpty().associate { (machine, models) ->
                    machine to newest(early[machine].orEmpty() + models)
                }
        early.keys.forEach(::save)
    }

    fun use(machine: String, model: UsedModel) {
        used = used + (machine to newest(listOf(model) + on(machine)))
        if (loaded) save(machine)
    }

    fun forget(machine: String) {
        used = used - machine
        store.save { remove(machine) }
    }

    private fun newest(models: List<UsedModel>) =
        models.distinctBy { it.agent to it.model }.take(MAX_RECENT_MODELS)

    private fun save(machine: String) {
        val models = on(machine)
        store.save { putString(machine, write(models)) }
    }
}

private const val MAX_RECENT_MODELS = 12

private fun write(models: List<UsedModel>) =
    JsonArray(
            models.map {
                buildJsonObject {
                    put("agent", it.agent)
                    put("model", it.model)
                    put("name", it.name)
                }
            }
        )
        .toString()

private fun read(text: String): List<UsedModel> =
    try {
        Json.parseToJsonElement(text).jsonArray.map { entry ->
            fun field(name: String) = entry.jsonObject.getValue(name).jsonPrimitive.content
            UsedModel(field("agent"), field("model"), field("name"))
        }
    } catch (_: IllegalArgumentException) {
        emptyList()
    } catch (_: NoSuchElementException) {
        emptyList()
    }
