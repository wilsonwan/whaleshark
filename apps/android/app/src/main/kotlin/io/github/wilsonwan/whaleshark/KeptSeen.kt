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
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

private const val MOST_SESSIONS = 50

/** The stamp of each seen file, by its path. */
internal typealias SeenMarks = Map<String, String>

/**
 * The changed files the person has seen, by connection and session. They stay on this phone, for
 * the sessions that were looked at last.
 */
@Stable
internal class KeptSeen(
    scope: CoroutineScope? = null,
    context: Context? = null,
    io: CoroutineDispatcher = Dispatchers.IO,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val store = OrderedPreferences("seen-changes", scope, context, io)
    private var all by mutableStateOf(emptyMap<String, SeenMarks>())

    fun on(machine: String, session: String) = all[key(machine, session)].orEmpty()

    suspend fun load() {
        val stored =
            store
                .read { file ->
                    file.all.map { (key, text) -> key to (text as? String)?.let(::read) }
                }
                .orEmpty()
        val newest =
            stored
                .filter { it.second != null }
                .sortedByDescending { it.second?.first }
                .take(MOST_SESSIONS)
                .associate { (key, row) -> key to row?.second.orEmpty() }
        all = newest + all
        val old = stored.map { it.first } - all.keys
        if (old.isNotEmpty()) store.save { old.forEach(::remove) }
    }

    /** Keeps the [stamp] a file was seen with, or forgets the file when it is null. */
    fun keep(machine: String, session: String, path: String, stamp: String?) {
        val before = on(machine, session)
        if (before[path] == stamp) return
        val key = key(machine, session)
        val marks = if (stamp == null) before - path else before + (path to stamp)
        all = all + (key to marks)
        val at = now()
        store.save { if (marks.isEmpty()) remove(key) else putString(key, write(at, marks)) }
    }

    fun forget(machine: String) {
        val gone = all.keys.filter { it.startsWith(key(machine, "")) }
        all = all - gone.toSet()
        store.save { gone.forEach(::remove) }
    }

    private fun key(machine: String, session: String) = "$machine\n$session"
}

private fun write(at: Long, marks: SeenMarks) = buildJsonObject {
    put("at", at)
    putJsonObject("files") { for ((path, stamp) in marks) put(path, stamp) }
}
    .toString()

private fun read(text: String): Pair<Long, SeenMarks>? =
    try {
        val stored = Json.parseToJsonElement(text).jsonObject
        stored.getValue("at").jsonPrimitive.long to
            stored.getValue("files").jsonObject.mapValues { it.value.jsonPrimitive.content }
    } catch (_: IllegalArgumentException) {
        null
    } catch (_: NoSuchElementException) {
        null
    }
