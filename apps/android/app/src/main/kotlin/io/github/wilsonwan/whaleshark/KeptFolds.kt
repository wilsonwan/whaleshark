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
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

private const val MOST_PROJECTS = 200

/** The names of the folded groups by project, the one changed last at the end. */
private typealias Folds = Map<String, Set<String>>

/**
 * The groups of threads that the person folded or opened, by connection and project. What is folded
 * stays on this phone, for the projects that were changed last. For a group that is folded at first
 * the choice lasts until the app ends.
 */
@Stable
internal class KeptFolds(
    scope: CoroutineScope? = null,
    context: Context? = null,
    io: CoroutineDispatcher = Dispatchers.IO,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val store = OrderedPreferences("project-folds", scope, context, io)
    private var folds by mutableStateOf<Folds>(emptyMap())
    private var untilTheEnd by mutableStateOf(emptyMap<String, Map<ThreadGroup, Boolean>>())
    private var loaded = false
    private val early = mutableListOf<(Folds) -> Folds>()

    /** Whether the person left [group] open or folded, or null when it is as at first. */
    fun opened(machine: String, project: String, group: ThreadGroup): Boolean? {
        val key = key(machine, project)
        if (group.folded) return untilTheEnd[key]?.get(group)
        return if (group.key in folds[key].orEmpty()) false else null
    }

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
                .associate { (key, entry) -> key to entry?.second.orEmpty() }
        folds = early.fold(before) { all, change -> change(all) }.newest()
        loaded = true
        early.clear()
        save(before)
    }

    fun keep(machine: String, project: String, group: ThreadGroup, open: Boolean) {
        val key = key(machine, project)
        if (group.folded) {
            untilTheEnd = untilTheEnd + (key to untilTheEnd[key].orEmpty() + (group to open))
            return
        }
        change { all ->
            val names = all[key].orEmpty()
            val next = if (open) names - group.key else names + group.key
            if (next == names) all else (all - key + (key to next)).newest()
        }
    }

    fun forget(machine: String) {
        fun isGone(key: String) = key.startsWith(key(machine, ""))
        untilTheEnd = untilTheEnd.filterKeys { !isGone(it) }
        change { all -> all.filterKeys { !isGone(it) } }
    }

    private fun change(how: (Folds) -> Folds) {
        val before = folds
        folds = how(before)
        if (loaded) save(before) else early += how
    }

    private fun save(before: Folds) {
        val after = folds
        val gone = before.keys - after.keys
        val changed = after.filter { (key, names) -> before[key] != names }
        if (gone.isEmpty() && changed.isEmpty()) return
        val at = now()
        store.save {
            gone.forEach(::remove)
            for ((key, names) in changed) putString(key, write(at, names))
        }
    }

    private fun key(machine: String, project: String) = "$machine\n$project"
}

private fun Folds.newest(): Folds =
    entries.filter { it.value.isNotEmpty() }.takeLast(MOST_PROJECTS).associate { it.toPair() }

private fun write(at: Long, names: Set<String>) = buildJsonObject {
    put("at", at)
    putJsonArray("folded") { names.forEach(::add) }
}
    .toString()

private fun read(text: String): Pair<Long, Set<String>>? =
    try {
        val stored = Json.parseToJsonElement(text).jsonObject
        val names =
            stored.getValue("folded").jsonArray.mapNotNull { name ->
                (name as? JsonPrimitive)?.takeIf { it.isString }?.content
            }
        stored.getValue("at").jsonPrimitive.long to names.toSet()
    } catch (_: IllegalArgumentException) {
        null
    } catch (_: NoSuchElementException) {
        null
    }
