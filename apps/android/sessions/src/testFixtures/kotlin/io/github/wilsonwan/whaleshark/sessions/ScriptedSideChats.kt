package io.github.wilsonwan.whaleshark.sessions

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

/** The side chats of a server with the `side-chats` feature. */
class ScriptedSideChats {
    private val chats = linkedMapOf<String, JsonObject>()

    /** Whether the first answer of a new one costs more. */
    var costsMore = false

    /** The side chat of [session], or null where it has none. */
    fun of(session: String) =
        chats.values.lastOrNull { it.text("session") == session && !it.flag("deleted") }

    operator fun get(chat: String) = chats[chat]

    internal fun open(session: String, fresh: Boolean): JsonObject {
        of(session)?.let { if (fresh) mark(it.text("id"), "deleted", true) else return it }
        val id = "side-${chats.size + 1}"
        chats[id] = buildJsonObject {
            put("id", id)
            put("session", session)
            put("working", false)
            put("empty", true)
            put("costsMore", costsMore)
            put("deleted", false)
        }
        return chats.getValue(id)
    }

    internal fun restore(chat: String): JsonObject {
        of(chats.getValue(chat).text("session"))?.let { mark(it.text("id"), "deleted", true) }
        val back = chats.remove(chat)
        chats[chat] = checkNotNull(back)
        return mark(chat, "deleted", false)
    }

    internal fun mark(chat: String, field: String, value: Boolean): JsonObject {
        val next = JsonObject(chats.getValue(chat) + (field to JsonPrimitive(value)))
        chats[chat] = next
        return next
    }

    private fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.content

    private fun JsonObject.flag(key: String) = getValue(key) == JsonPrimitive(true)
}
