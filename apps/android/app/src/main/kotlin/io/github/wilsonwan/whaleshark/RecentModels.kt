package io.github.wilsonwan.whaleshark

import android.content.Context
import android.content.SharedPreferences
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.edit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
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
    private val scope: CoroutineScope? = null,
    private val context: Context? = null,
) {
    private var used by mutableStateOf(emptyMap<String, List<UsedModel>>())
    private var loaded = false

    fun on(machine: String) = used[machine].orEmpty()

    suspend fun load() {
        val stored =
            withContext(Dispatchers.IO) {
                store()?.all.orEmpty().mapNotNull { (machine, text) ->
                    (text as? String)?.let { machine to read(it) }
                }
            }
        val early = used
        loaded = true
        used =
            early +
                stored.associate { (machine, models) ->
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
        scope?.launch(Dispatchers.IO) { store()?.edit { remove(machine) } }
    }

    private fun newest(models: List<UsedModel>) =
        models.distinctBy { it.agent to it.model }.take(MAX_RECENT_MODELS)

    private fun save(machine: String) {
        scope?.launch(Dispatchers.IO) {
            val models = used[machine] ?: return@launch
            store()?.edit { putString(machine, write(models)) }
        }
    }

    private fun store(): SharedPreferences? =
        context?.getSharedPreferences("recent-models", Context.MODE_PRIVATE)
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
