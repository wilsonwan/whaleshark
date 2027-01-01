package io.github.wilsonwan.whaleshark

import android.content.Context
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put

private const val MOST_PLACES = 500

/**
 * The newest item that the person has seen of each conversation of a project, by connection and
 * session. They stay on this phone, for the conversations that were read last.
 */
internal class KeptPlaces(
    private val scope: CoroutineScope? = null,
    context: Context? = null,
    io: CoroutineDispatcher = Dispatchers.IO,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private class Kept(val at: Long, val seq: Long)

    val sideChats = context?.let { OrderedPreferences("last-side-chats", scope, it, io) }
    private val store = OrderedPreferences("seen-places", scope, context, io)
    private val all = LinkedHashMap<String, Kept>()
    private val loaded = CompletableDeferred<Unit>().apply { if (context == null) complete(Unit) }

    suspend fun load() {
        val stored =
            store
                .read { file ->
                    file.all.map { (key, text) -> key to (text as? String)?.let(::read) }
                }
                .orEmpty()
        val kept = stored.mapNotNull { (key, row) -> row?.let { key to it } }
        for ((key, row) in kept.sortedBy { it.second.at }.takeLast(MOST_PLACES)) all[key] = row
        val old = stored.map { it.first } - all.keys
        if (old.isNotEmpty()) store.save { old.forEach(::remove) }
        loaded.complete(Unit)
    }

    /** The seq of the newest seen item, or null when it is not known. */
    suspend fun on(machine: String, session: String): Long? {
        loaded.await()
        return all[key(machine, session)]?.seq
    }

    suspend fun keep(machine: String, session: String, seq: Long) {
        loaded.await()
        val key = key(machine, session)
        if (all[key]?.seq == seq) return
        all.remove(key)
        val place = Kept(now(), seq)
        all[key] = place
        val old = all.keys.take(maxOf(all.size - MOST_PLACES, 0))
        old.forEach(all::remove)
        store.save {
            putString(key, write(place.at, seq))
            old.forEach(::remove)
        }
    }

    fun forget(machine: String) {
        scope?.launch {
            val keys = sideChats?.read {
                it.all.keys.filter { name -> name.startsWith("$machine\n") }
            }
            sideChats?.save { keys?.forEach { remove(it) } }
        }
        val gone = all.keys.filter { it.startsWith(key(machine, "")) }
        gone.forEach(all::remove)
        store.save { gone.forEach(::remove) }
    }

    private fun key(machine: String, session: String) = "$machine\n$session"

    private fun write(at: Long, seq: Long) = buildJsonObject {
        put("at", at)
        put("seq", seq)
    }
        .toString()

    private fun read(text: String): Kept? =
        try {
            val stored = Json.parseToJsonElement(text).jsonObject
            Kept(
                stored.getValue("at").jsonPrimitive.long,
                stored.getValue("seq").jsonPrimitive.long,
            )
        } catch (_: IllegalArgumentException) {
            null
        } catch (_: NoSuchElementException) {
            null
        }
}
