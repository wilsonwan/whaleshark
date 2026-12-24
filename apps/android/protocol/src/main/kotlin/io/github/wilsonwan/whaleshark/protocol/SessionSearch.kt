package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

const val CONVERSATION_SEARCH = "conversation-search"

/** A piece of the line around the found words. [found] marks what matched the search. */
data class FoundPiece(val text: String, val found: Boolean)

/** The newest place in a session where the words are, with one line of text around them. */
data class FoundPlace(
    val session: String,
    val item: String,
    val seq: Long,
    val time: Long,
    val line: List<FoundPiece>,
)

/** [complete] is false while the server still reads older conversations. */
data class FoundPlaces(
    val epoch: String,
    val places: List<FoundPlace>,
    val sessions: List<Entity>,
    val complete: Boolean,
)

internal fun readFoundPlaces(f: Fields) =
    FoundPlaces(
        f.text("epoch", Limits.MAX_EPOCH_LENGTH),
        f.list("places", max = Limits.MAX_FOUND_SESSIONS) { place ->
            FoundPlace(
                place.text("session", Limits.MAX_ENTITY_ID_LENGTH),
                place.text("item", Limits.MAX_ITEM_ID_LENGTH),
                place.count("seq"),
                place.count("time"),
                place.list("line", max = Limits.MAX_FOUND_PIECES) {
                    FoundPiece(it.text("text", Limits.MAX_FOUND_LINE_LENGTH), it.boolean("found"))
                },
            )
        },
        f.sessions(Limits.MAX_FOUND_SESSIONS),
        f.boolean("complete"),
    )

/** Fails on a [query] that is blank or that [fitsArchiveQuery] refuses. */
fun searchConversations(query: String) =
    SessionCall(
        SessionMethods.search,
        buildJsonObject {
            require(fitsArchiveQuery(query) && archiveQuery(query) != null)
            put("query", query)
        },
    )
