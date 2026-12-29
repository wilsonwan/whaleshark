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
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

private const val KEY = "filter"

/** What the list of sessions is limited to. It stays on this phone until the person changes it. */
@Stable
internal class KeptShownOnly(
    scope: CoroutineScope? = null,
    context: Context? = null,
    io: CoroutineDispatcher = Dispatchers.IO,
) {
    private val store = OrderedPreferences("shown-only", scope, context, io)
    var filter by mutableStateOf(HomeFilter())
        private set

    private var loaded = false
    private val early = mutableListOf<(HomeFilter) -> HomeFilter>()

    suspend fun load() {
        val stored = store.read { it.all[KEY] }
        val before = (stored as? String)?.let(::read) ?: HomeFilter()
        filter = early.fold(before) { all, change -> change(all) }
        loaded = true
        early.clear()
        if (filter != before || stored != null && !filter.active) save()
    }

    fun choose(next: HomeFilter) = change {
        if (it.project?.id == next.project?.id) next.withPlacesOf(it) else next
    }

    /**
     * Keeps the filter as [now], which is what it means with the folders the computers have.
     * Limited to one computer, it says nothing about the places of its folder on the others.
     */
    fun follow(now: HomeFilter) {
        val next = if (now.connection == null) now else now.withPlacesOf(filter)
        if (next != filter) change { next }
    }

    /** Takes a connection that was removed out of the filter. */
    fun forget(machine: String) = change { it.without(machine) }

    private fun change(how: (HomeFilter) -> HomeFilter) {
        if (!loaded) early += how
        val next = how(filter)
        if (next == filter) return
        filter = next
        if (loaded) save()
    }

    private fun save() {
        val text = if (filter.active) write(filter) else null
        store.save { if (text == null) remove(KEY) else putString(KEY, text) }
    }
}

private fun HomeFilter.withPlacesOf(earlier: HomeFilter) =
    copy(project = project?.run { copy(places = earlier.project?.places.orEmpty() + places) })

private fun HomeFilter.without(machine: String): HomeFilter {
    val left = project?.run { copy(places = places - machine) }
    val isGone = left != project && left?.places?.isEmpty() == true
    return HomeFilter(connection.takeIf { it != machine }, left.takeUnless { isGone })
}

private fun write(filter: HomeFilter) = buildJsonObject {
    filter.connection?.let { put("connection", it) }
    filter.project?.let { folder ->
        putJsonObject("folder") {
            put("id", folder.id)
            put("name", folder.name)
            putJsonObject("places") { for ((machine, id) in folder.places) put(machine, id) }
        }
    }
}
    .toString()

private fun JsonElement.text(): String {
    require(this is JsonPrimitive && isString)
    return content
}

/** Null when any part of it cannot be read. */
private fun read(text: String): HomeFilter? =
    try {
        val stored = Json.parseToJsonElement(text).jsonObject
        HomeFilter(
            stored["connection"]?.text(),
            stored["folder"]?.jsonObject?.let { folder ->
                ProjectFilter(
                    folder.getValue("id").text(),
                    folder.getValue("name").text(),
                    folder.getValue("places").jsonObject.mapValues { it.value.text() },
                )
            },
        )
    } catch (_: IllegalArgumentException) {
        null
    } catch (_: NoSuchElementException) {
        null
    }
