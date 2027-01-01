package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

const val QUICK_REPLIES = "quick-replies"
const val SIDE_CHAT_KEYS = "side-chat-keys"
const val SIDE_CHAT_LIST = "side-chat-list"
const val COMPOSER_REFERENCES = "composer-references"
const val SIDE_CHATS = "side-chats"
const val REPLACE_SIDE_CHAT = "replace-side-chat"

data class QuickReply(
    val session: String,
    val message: String,
    val text: String,
    val complete: Boolean,
)

fun readQuickReply(event: Event): QuickReply? {
    if (event.name != "quickReplies.changed") return null
    val data = Fields(event.data, "data")
    return try {
        QuickReply(
            data.text("session", Limits.MAX_ENTITY_ID_LENGTH),
            data.text("message", Limits.MAX_ENTITY_ID_LENGTH),
            data.string("text").takeIf { it.length <= 8192 } ?: return null,
            data.boolean("complete"),
        )
    } catch (_: JsonReadException) {
        null
    }
}

/** A chat beside a session. Its [id] takes the place of a session's to read its timeline. */
data class SideChat(
    val id: String,
    val session: String,
    /** Whether it is answering now. */
    val working: Boolean,
    /** Whether nothing was asked in it yet. */
    val empty: Boolean,
    /** Whether its first answer reads the session's long conversation anew, which costs more. */
    val costsMore: Boolean,
    /** A deleted one comes back with [SideChats.restore], for at least ten minutes. */
    val deleted: Boolean,
    val accepted: Boolean? = null,
)

private fun readSideChat(f: Fields) =
    SideChat(
        f.text("id", Limits.MAX_ENTITY_ID_LENGTH),
        f.text("session", Limits.MAX_ENTITY_ID_LENGTH),
        f.boolean("working"),
        f.boolean("empty"),
        f.boolean("costsMore"),
        f.boolean("deleted"),
        if ("accepted" in f.json) f.boolean("accepted") else null,
    )

/** The state of a side chat that [event] tells, or null when it tells something else. */
fun readSideChatEvent(event: Event) =
    if (event.name == "sideChats.changed") readSideChat(Fields(event.data, "data")) else null

data class FoundChat(val id: String, val session: String, val title: String)

data class SideChatSummary(
    val id: String,
    val session: String,
    val title: String,
    val created: Long,
    val state: String,
)

fun readSideChatListEvent(event: Event): String? =
    if (event.name == "sideChats.listChanged")
        Fields(event.data, "data").text("session", Limits.MAX_ENTITY_ID_LENGTH)
    else null

object SideChats {
    private val listed =
        SessionMethod("sideChats.list") { result ->
            result.array("chats").mapIndexed { index, value ->
                val path = "${result.at("chats")}[$index]"
                val row = Fields(readObject(value, path), path)
                SideChatSummary(
                    row.text("id", Limits.MAX_ENTITY_ID_LENGTH),
                    row.text("session", Limits.MAX_ENTITY_ID_LENGTH),
                    row.text("title", 80),
                    row.count("created"),
                    row.one("state", "working", "done", "stopped", "interrupted", "failed"),
                )
            }
        }

    private val found =
        SessionMethod("sideChats.find") { result ->
            result.list("chats", max = Limits.MAX_FIND_PATHS) { row ->
                FoundChat(
                    row.text("id", Limits.MAX_ENTITY_ID_LENGTH),
                    row.text("session", Limits.MAX_ENTITY_ID_LENGTH),
                    row.text("title", 240),
                )
            }
        }

    fun find(query: String): SessionCall<List<FoundChat>> {
        require(query.codePointCount(0, query.length) <= Limits.MAX_FIND_QUERY_LENGTH)
        return SessionCall(found, buildJsonObject { put("query", query) })
    }

    private val opened = SessionMethod("sideChats.open") { readSideChat(it.fields("chat")) }
    private val receipt = SessionMethod("sideChats.received") { it.boolean("accepted") }
    private val sent = SessionMethod("sideChats.send") { Unit }
    private val stopped = SessionMethod("sideChats.stop") { Unit }
    private val deleted = SessionMethod("sideChats.delete") { Unit }
    private val restored = SessionMethod("sideChats.restore") { readSideChat(it.fields("chat")) }

    internal val methods = listOf(listed, found, opened, receipt, sent, stopped, deleted, restored)

    fun list(session: String, archived: Boolean = false) =
        SessionCall(
            listed,
            buildJsonObject {
                put("session", entityId(session))
                if (archived) put("archived", true)
            },
        )

    /**
     * Gives the side chat of a session, or makes one, and readies its agent. When given, [replace]
     * must name the current chat.
     */
    fun open(
        session: String,
        replace: String? = null,
        check: String? = null,
        create: Boolean = false,
        chat: String? = null,
    ) =
        SessionCall(
            opened,
            buildJsonObject {
                put("session", entityId(session))
                require(listOf(create, chat != null, replace != null).count { it } <= 1)
                if (create) put("create", true)
                if (chat != null) put("chat", entityId(chat))
                if (check != null) put("check", check)
                if (replace != null) {
                    put("fresh", true)
                    put("replace", entityId(replace))
                }
            },
        )

    fun received(session: String, key: String) =
        SessionCall(
            receipt,
            buildJsonObject {
                put("session", entityId(session))
                put("key", key)
            },
        )

    fun send(
        chat: String,
        text: String,
        quotes: List<QuoteLink> = emptyList(),
        key: String? = null,
    ) =
        SessionCall(
            sent,
            buildJsonObject {
                require(validMessage(text))
                put("chat", entityId(chat))
                put("text", text)
                if (key != null) put("key", key)
                if (quotes.isNotEmpty()) put("quotes", quotePlaces(quotes))
            },
        )

    private fun <T> on(chat: String, method: SessionMethod<T>) =
        SessionCall(method, buildJsonObject { put("chat", entityId(chat)) })

    fun stop(chat: String) = on(chat, stopped)

    fun delete(chat: String) = on(chat, deleted)

    /** Restores an archived side chat. */
    fun restore(chat: String) = on(chat, restored)
}
