package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

const val SESSION_SEARCH = "session-search"

data class SearchLink(val number: Long, val title: String)

data class SessionSearch(val branch: String?, val links: List<SearchLink>)

internal fun readSessionSearch(data: Fields): SessionSearch? {
    val search = data.nullable("search") { _, _ -> data.fields("search") }
    val branch =
        search?.optional("branch") { _, _ -> search.text("branch", 4096) }
            ?: data.nullable("worktree") { _, _ ->
                data.fields("worktree").optional("branch", ::readString)
            }
    if (search == null && branch == null) return null
    val links =
        search?.list("links", max = 100) {
            SearchLink(it.count("number"), it.bounded("title", 300))
        }
    return SessionSearch(branch, links.orEmpty())
}

const val CONVERSATION_SEARCH = "conversation-search"
const val PROJECT_CONVERSATION_SEARCH = "project-conversation-search"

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
fun searchConversations(query: String, project: String? = null, mission: String? = null) =
    SessionCall(
        SessionMethods.search,
        buildJsonObject {
            require(fitsArchiveQuery(query) && archiveQuery(query) != null)
            put("query", query)
            if (project != null) put("project", project)
            if (mission != null) put("mission", mission)
        },
    )
