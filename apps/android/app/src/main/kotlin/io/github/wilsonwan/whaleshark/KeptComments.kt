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
    private var all by mutableStateOf(emptyMap<String, List<LineComment>>())

    private var failed by mutableStateOf(emptySet<String>())

    fun unsaved(machine: String, session: String) = key(machine, session) in failed

    fun on(machine: String, session: String) = all[key(machine, session)].orEmpty()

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

    fun keep(machine: String, session: String, comments: List<LineComment>) {
        val key = key(machine, session)
        all = all + (key to comments)
        val at = System.currentTimeMillis()
        store.saveChecked({ saved ->
            if (all[key] == comments) failed = if (saved) failed - key else failed + key
        }) {
            if (comments.isEmpty()) remove(key) else putString(key, write(at, comments))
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

private fun write(at: Long, comments: List<LineComment>) = buildJsonObject {
    put("at", at)
    putJsonArray("comments") {
        for (comment in comments) addJsonObject {
            put("id", comment.id)
            put("path", comment.path)
            put("removed", comment.place.removed)
            put("line", comment.place.line)
            put("code", hideKeys(comment.place.code))
            put("row", comment.place.at)
            put("text", hideKeys(comment.text))
        }
    }
}
    .toString()

private fun read(text: String): List<LineComment>? =
    try {
        val stored = Json.parseToJsonElement(text).jsonObject
        fun JsonObject.of(name: String) = getValue(name).jsonPrimitive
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
                ),
                row.of("text").content,
            )
        }
    } catch (_: IllegalArgumentException) {
        null
    } catch (_: NoSuchElementException) {
        null
    }
