package io.github.wilsonwan.whaleshark

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

internal const val MOST_KEPT_CARDS = 50
internal const val MOST_CARD_CHATS = 200

/**
 * A question that had a card in a chat, or anything that the person put away there. It has no words
 * of what was asked or answered. The [id] is that of the request of the [session], or without one
 * that of what the coordinator asked. The words are at [seq] in the conversation of the session.
 */
internal data class KeptCard(
    val id: String,
    val session: String?,
    val at: Long,
    val seq: Long = 0,
    val thread: String? = null,
    val question: Boolean = false,
    val away: Boolean = false,
    /**
     * The place in the conversation with the coordinator of what gave the question its place, which
     * is news or a message, or 0 where it came up. Null until its place was on the page.
     */
    val told: Long? = null,
) {
    val key
        get() = cardKey(session, id)
}

internal fun cardKey(session: String?, id: String) = "card-${session ?: "ask"}-$id"

/**
 * The [KeptCard]s of each chat, by connection and session. They stay on this phone, for the chats
 * that changed last.
 */
internal class KeptCards(
    scope: CoroutineScope? = null,
    context: Context? = null,
    io: CoroutineDispatcher = Dispatchers.IO,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val store = OrderedPreferences("chat-cards", scope, context, io)
    private val all = LinkedHashMap<String, List<KeptCard>>()

    /** Whether what was stored is known. */
    var ready by mutableStateOf(context == null)
        private set

    suspend fun load() {
        val stored =
            store
                .read { file ->
                    file.all.map { (key, text) -> key to (text as? String)?.let(::read) }
                }
                .orEmpty()
        val kept = stored.mapNotNull { (key, chat) -> chat?.let { key to it } }
        for ((key, chat) in kept.sortedBy { it.second.first }.takeLast(MOST_CARD_CHATS)) all[key] =
            chat.second
        val old = stored.map { it.first } - all.keys
        if (old.isNotEmpty()) store.save { old.forEach(::remove) }
        ready = true
    }

    /** The oldest first. */
    fun on(machine: String, chat: String) = all[key(machine, chat)].orEmpty()

    /** Only a question already kept here can remember a later place on the page. */
    fun keepPlaces(machine: String, chat: String, places: Map<String, Long?>) {
        if (places.isEmpty()) return
        val next =
            on(machine, chat).map { card ->
                val told = places[card.key]
                if (card.question && told != null && told > (card.told ?: -1))
                    card.copy(told = told)
                else card
            }
        keep(machine, chat, next)
    }

    fun keep(machine: String, chat: String, cards: List<KeptCard>) {
        val key = key(machine, chat)
        val next = cards.takeLast(MOST_KEPT_CARDS)
        if (next == all[key].orEmpty()) return
        all.remove(key)
        if (next.isNotEmpty()) all[key] = next
        val old = all.keys.take(maxOf(all.size - MOST_CARD_CHATS, 0))
        old.forEach(all::remove)
        val at = now()
        store.save {
            if (next.isEmpty()) remove(key) else putString(key, write(at, next))
            old.forEach(::remove)
        }
    }

    fun forget(machine: String) {
        val gone = all.keys.filter { it.startsWith(key(machine, "")) }
        gone.forEach(all::remove)
        store.save { gone.forEach(::remove) }
    }

    private fun key(machine: String, chat: String) = "$machine\n$chat"
}

private fun write(at: Long, cards: List<KeptCard>) = buildJsonObject {
    put("at", at)
    putJsonArray("cards") {
        for (card in cards) addJsonObject {
            put("id", card.id)
            put("session", card.session)
            put("at", card.at)
            put("seq", card.seq)
            put("thread", card.thread)
            put("question", card.question)
            put("away", card.away)
            if (card.told != null) put("told", card.told)
        }
    }
}
    .toString()

private fun read(text: String): Pair<Long, List<KeptCard>>? =
    try {
        val stored = Json.parseToJsonElement(text).jsonObject
        stored.getValue("at").jsonPrimitive.long to
            stored.getValue("cards").jsonArray.map(::card).takeLast(MOST_KEPT_CARDS)
    } catch (_: IllegalArgumentException) {
        null
    } catch (_: NoSuchElementException) {
        null
    }

private fun card(stored: JsonElement): KeptCard {
    val row = stored.jsonObject
    fun words(name: String) = row.getValue(name).jsonPrimitive.contentOrNull
    return KeptCard(
        requireNotNull(words("id")),
        words("session"),
        row.getValue("at").jsonPrimitive.long,
        row.getValue("seq").jsonPrimitive.long,
        words("thread"),
        row.getValue("question").jsonPrimitive.boolean,
        row.getValue("away").jsonPrimitive.boolean,
        row["told"]?.jsonPrimitive?.longOrNull,
    )
}
