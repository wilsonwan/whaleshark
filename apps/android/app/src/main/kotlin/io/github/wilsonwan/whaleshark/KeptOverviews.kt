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
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

private const val MOST_PROJECTS = 200

/** Whether the overview is open by project, the one changed last at the end. */
private typealias OpenOverviews = Map<String, Boolean>

/**
 * Whether the person left the overview of a project open or closed beside its chat, by connection
 * and project. It stays on this phone, for the projects that were changed last.
 */
@Stable
internal class KeptOverviews(
    scope: CoroutineScope? = null,
    context: Context? = null,
    io: CoroutineDispatcher = Dispatchers.IO,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val store = OrderedPreferences("project-overviews", scope, context, io)
    private var choices by mutableStateOf<OpenOverviews>(emptyMap())
    private val early = mutableListOf<(OpenOverviews) -> OpenOverviews>()

    /** Whether the stored choices are known. Without a [Context] nothing is stored. */
    var loaded by mutableStateOf(context == null)
        private set

    /** Null for a project whose overview the person never opened or closed. */
    fun open(machine: String, project: String): Boolean? = choices[key(machine, project)]

    suspend fun load() {
        val stored =
            store
                .read { file ->
                    file.all.mapValues { (_, text) -> (text as? String)?.let(::read) }
                }
                .orEmpty()
        val before =
            stored.entries
                .sortedBy { it.value?.first }
                .associate { (key, entry) -> key to entry?.second }
        val known = before.entries.mapNotNull { (key, open) -> open?.let { key to it } }.toMap()
        choices = early.fold(known) { all, change -> change(all) }.newest()
        loaded = true
        early.clear()
        save(before)
    }

    fun keep(machine: String, project: String, open: Boolean) {
        val key = key(machine, project)
        change { all -> if (all[key] == open) all else (all - key + (key to open)).newest() }
    }

    fun forget(machine: String) = change { all ->
        all.filterKeys { !it.startsWith(key(machine, "")) }
    }

    private fun change(how: (OpenOverviews) -> OpenOverviews) {
        val before = choices
        choices = how(before)
        if (loaded) save(before) else early += how
    }

    private fun save(before: Map<String, Boolean?>) {
        val after = choices
        val gone = before.keys - after.keys
        val changed = after.filter { (key, open) -> before[key] != open }
        if (gone.isEmpty() && changed.isEmpty()) return
        val at = now()
        store.save {
            gone.forEach(::remove)
            for ((key, open) in changed) putString(key, write(at, open))
        }
    }

    private fun key(machine: String, project: String) = "$machine\n$project"
}

private fun OpenOverviews.newest(): OpenOverviews =
    if (size <= MOST_PROJECTS) this
    else entries.toList().takeLast(MOST_PROJECTS).associate { it.toPair() }

private fun write(at: Long, open: Boolean) = buildJsonObject {
    put("at", at)
    put("open", open)
}
    .toString()

private fun read(text: String): Pair<Long, Boolean>? =
    try {
        val stored = Json.parseToJsonElement(text).jsonObject
        val at = (stored["at"] as? JsonPrimitive)?.longOrNull
        val open = (stored["open"] as? JsonPrimitive)?.booleanOrNull
        if (at == null || open == null) null else at to open
    } catch (_: IllegalArgumentException) {
        null
    }
