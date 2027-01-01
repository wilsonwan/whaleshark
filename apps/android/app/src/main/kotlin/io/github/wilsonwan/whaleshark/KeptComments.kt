package io.github.wilsonwan.whaleshark

import android.content.Context
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.protocol.hideKeys
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/**
 * The line comments that were not sent yet, by connection and session. They stay on this phone
 * until they are sent or removed, with each key in them masked.
 */
@Stable
internal class KeptComments(
    scope: CoroutineScope? = null,
    context: Context? = null,
    io: CoroutineDispatcher = Dispatchers.IO,
) {
    private val store = OrderedPreferences("line-comments", scope, context, io)
    private var all by mutableStateOf(emptyMap<String, Batch>())

    private var failed by mutableStateOf(emptySet<String>())

    fun unsaved(machine: String, session: String) = key(machine, session) in failed

    fun waitingSessions(machine: String) =
        all.filterValues { it.comments.isNotEmpty() }
            .keys
            .filter { it.startsWith("$machine\n") }
            .map { it.substringAfter('\n') }

    fun on(machine: String, session: String) = all[key(machine, session)]?.comments.orEmpty()

    fun pending(machine: String, session: String): Pair<String, String>? {
        val batch = all[key(machine, session)] ?: return null
        return batch.messageKey?.let { commentsMessage(batch.comments) to it }
    }

    suspend fun load() {
        val stored =
            store
                .read { file ->
                    file.all.map { (key, text) -> key to (text as? String)?.let(::read) }
                }
                .orEmpty()
        val kept = stored.mapNotNull { (key, comments) -> comments?.let { key to it } }.toMap()
        all = kept + all
        val unreadable = stored.map { it.first } - all.keys
        if (unreadable.isNotEmpty()) store.save { unreadable.forEach(::remove) }
    }

    fun keep(
        machine: String,
        session: String,
        comments: List<LineComment>,
        messageKey: String? = null,
    ): Job? {
        val key = key(machine, session)
        val batch = Batch(comments, messageKey)
        all = all + (key to batch)
        val at = System.currentTimeMillis()
        return store.saveChecked({ saved ->
            if (all[key] == batch) failed = if (saved) failed - key else failed + key
        }) {
            if (comments.isEmpty()) remove(key) else putString(key, write(at, batch))
        }
    }

    fun forget(machine: String) {
        val gone = all.keys.filter { it.startsWith(key(machine, "")) }
        all = all - gone.toSet()
        failed = failed - gone.toSet()
        store.save { gone.forEach(::remove) }
    }

    private fun key(machine: String, session: String) = "$machine\n$session"
}

private data class Batch(val comments: List<LineComment>, val messageKey: String?)

private fun write(at: Long, batch: Batch) = buildJsonObject {
    put("at", at)
    batch.messageKey?.let { put("messageKey", it) }
    putJsonArray("comments") {
        for (comment in batch.comments) addJsonObject {
            put("id", comment.id)
            put("path", comment.path)
            put("removed", comment.place.removed)
            put("line", comment.place.line)
            comment.place.startLine?.let { put("startLine", it) }
            comment.place.origin?.let { put("origin", it) }
            put("code", hideKeys(comment.place.code))
            put("row", comment.place.at)
            put("text", hideKeys(comment.text))
        }
    }
}
    .toString()

private fun read(text: String): Batch? =
    try {
        val stored = Json.parseToJsonElement(text).jsonObject
        fun JsonObject.of(name: String) = getValue(name).jsonPrimitive
        val comments =
            stored.getValue("comments").jsonArray.map {
                val row = it.jsonObject
                LineComment(
                    row.of("id").long,
                    row.of("path").content,
                    LinePlace(
                        row.of("removed").boolean,
                        row.of("line").long,
                        row.of("code").content,
                        row.of("row").content,
                        row["startLine"]?.jsonPrimitive?.long,
                        row["origin"]?.jsonPrimitive?.content,
                    ),
                    row.of("text").content,
                )
            }
        Batch(comments, stored["messageKey"]?.jsonPrimitive?.content)
    } catch (_: IllegalArgumentException) {
        null
    } catch (_: NoSuchElementException) {
        null
    }
